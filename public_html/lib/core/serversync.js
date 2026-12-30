// SPDX-License-Identifier: GPL-3.0-or-later
/* Production server sync — the client half of the /v1 overlay API.
   On boot, ask the backend who we are. With a real Toolhub session, pull the
   server-side overlay into the localStorage cache (store.js) and register the
   write-through hook so every later mutation is pushed back. Logged out, the
   app stays read-only for write features; we only remember whether OAuth is
   configured so the UI can offer the real sign-in. */
import { reportFailure } from "./failures.js";
import { backendGetJson, backendPutJson, backendWriteJson, invalidateApiCacheForOfficialWrite } from "./api.js";
import { isJsonArray, isJsonRecord } from "./json.js";
import { readSession, readWriteReply, validOverlayValue } from "./server-payloads.js";
import { beginServerSession, serverSession, setServerUser } from "./session.js";
import { DEMO_KEYS, SOURCE, SYNC_STATUS, demoStore, setStoreSync, withSyncMuted } from "./store.js";

function writeIdentity() {
	const state = serverSession();
	return state.phase === "hydrating" || state.phase === "signed-in" ? state.identity : null;
}
// Pushes are serialized on one chain so overlay writes reach the server in
// mutation order (each key's PUT replaces that key's server copy wholesale).
let chain = Promise.resolve();

export function oauthAvailable() {
	const state = serverSession();
	return state.phase === "guest" ? state.oauth : state.phase !== "pending";
}

export function devLoginAvailable() {
	const state = serverSession();
	return state.phase === "guest" && state.devLogin;
}

export function officialWriteAvailable() {
	return writeIdentity()?.officialWrites ?? false;
}

/** Session CSRF token, for the sign-out form (every other write sends it as a header). */
export function csrfToken() {
	return writeIdentity()?.csrf ?? "";
}

/** @overload
 * @param {string} method
 * @param {"/v1/issue-reports/"} path
 * @param {unknown} [body]
 * @returns {Promise<import("./server-payloads.js").PublishedIssue | null>}
 */
/** @overload
 * @param {string} method
 * @param {"/v1/toolinfo/signing-payload/"} path
 * @param {unknown} [body]
 * @returns {Promise<import("./server-payloads.js").SigningPayload>}
 */
/** @overload
 * @param {string} method
 * @param {"/v1/toolinfo/ownership-challenges/"} path
 * @param {unknown} [body]
 * @returns {Promise<import("./server-payloads.js").OwnershipChallenge | null>}
 */
/** @overload
 * @param {string} method
 * @param {"/v1/me/account-links/toolforge/challenges/"} path
 * @param {unknown} [body]
 * @returns {Promise<import("./server-payloads.js").AccountChallenge>}
 */
/** @overload
 * @param {string} method
 * @param {string} path
 * @param {unknown} [body]
 * @returns {Promise<import("./server-payloads.js").WriteReply | null>}
 */
/**
 * Perform a CSRF-protected backend write that may call official Toolhub.
 * @param {string} method
 * @param {string} path
 * @param {unknown} [body]
 * @returns {Promise<import("./server-payloads.js").WriteReply | null>}
 */
export function serverWrite(method, path, body) {
	const csrf = csrfToken();
	if (!csrf) throw new Error("Toolhub sign-in is required");
	return backendWriteJson(method, path, body, csrf).then((value) => readWriteReply(path, value));
}

/**
 * Perform a CSRF-protected backend write that may call official Toolhub.
 * @param {string} method
 * @param {string} path
 * @param {unknown} [body]
 * @returns {Promise<import("./server-payloads.js").WriteReply | null>}
 */
export function officialWrite(method, path, body) {
	if (!officialWriteAvailable()) {
		throw new Error(csrfToken() ? "Toolhub OAuth grant is required" : "Toolhub sign-in is required");
	}
	return serverWrite(method, path, body).then((data) => {
		invalidateApiCacheForOfficialWrite(method, path, body, data);
		return data;
	});
}

/** @param {unknown} value */
function text(value) {
	return typeof value === "string" ? value : undefined;
}

/**
 * Normalize local metadata returned by official-first write endpoints.
 * @param {unknown} value
 * @param {string[]} [extraLocalKeys]
 * @returns {Record<string, unknown>}
 */
export function lifecycleMeta(value, extraLocalKeys = []) {
	const res = isJsonRecord(value) ? value : {};
	const local = isJsonRecord(res.local) ? res.local : {};
	const syncStatus =
		text(local.syncStatus) ||
		text(res.syncStatus) ||
		(res.result === SYNC_STATUS.official ? SYNC_STATUS.official : SYNC_STATUS.localFallback);
	const response = local.toolhubResponse || res.toolhubResponse;
	const detail = isJsonRecord(response) ? response : undefined;
	const status = local.toolhubStatus ?? res.toolhubStatus ?? detail?.status_code ?? detail?.status;
	const code = local.toolhubCode ?? res.toolhubCode ?? detail?.code;
	const errors = local.validationErrors || res.validationErrors;
	const owned = local.viewerOwned ?? res.viewerOwned;
	/** @type {Record<string, unknown>} */
	const meta = {
		source: text(local.source) || (syncStatus === SYNC_STATUS.official ? SOURCE.official : SOURCE.local),
		syncStatus,
		lastSyncedAt: text(local.lastSyncedAt) || text(res.lastSyncedAt),
		lastError: text(local.lastError) || text(res.lastError),
		toolhubResponse: detail,
		toolhubStatus: typeof status === "number" ? status : undefined,
		toolhubCode: typeof code === "number" ? code : text(code),
		validationErrors: isJsonArray(errors) ? errors : undefined,
		viewerOwned: typeof owned === "boolean" ? owned : undefined,
		officialId: Number.isSafeInteger(local.officialId) ? local.officialId : undefined
	};
	for (const key of extraLocalKeys) meta[key] = text(local[key]);
	for (const key of Object.keys(meta)) if (meta[key] === undefined) delete meta[key];
	return meta;
}

/**
 * @param {string} key
 * @param {unknown} value
 * @param {import("./session.js").ServerIdentity} identity
 */
function push(key, value, identity) {
	chain = chain.then(() => {
		const state = serverSession();
		if (state.phase === "signed-in" && state.identity === identity) {
			return backendPutJson(`/v1/overlay/${encodeURIComponent(key)}`, value, identity.csrf);
		}
	});
}

/** @returns {Promise<boolean>} true when a real server session is active */
export async function initServerSync() {
	setStoreSync(null);
	const request = beginServerSession();
	let me;
	try {
		me = readSession(await backendGetJson("/v1/user/"));
	} catch {
		if (request.guest()) reportFailure("session-read");
		return false; // backend unreachable -> read-only write features
	}
	if (!me) {
		// Resolve protected routes before waiting for optional sign-in capabilities.
		const guest = request.guest();
		if (!guest) return false;
		/** @type {unknown} */
		let cfg;
		try {
			cfg = await backendGetJson("/v1/config/");
		} catch {
			reportFailure("session-config");
			cfg = null;
		}
		if (serverSession() === guest) {
			setServerUser(null, {
				oauth: isJsonRecord(cfg) && cfg.oauth === true,
				devLogin: isJsonRecord(cfg) && cfg.devLogin === true
			});
		}
		return false;
	}
	const complete = request.hydrate(me);
	if (!complete) return false;
	/** @type {unknown} */
	let overlay;
	try {
		overlay = await backendGetJson("/v1/overlay/");
	} catch {
		overlay = null;
	}
	return complete(() => {
		if (isJsonRecord(overlay)) {
			// PUT replaces a complete collection. Do not write a stale local copy
			// over a collection we could not read, even when sibling keys are valid.
			/** @type {Set<string>} */
			const invalid = new Set();
			withSyncMuted(() => {
				for (const key of Object.values(DEMO_KEYS)) {
					if (!Object.hasOwn(overlay, key)) continue;
					if (!validOverlayValue(key, overlay[key]) || !demoStore.set(key, overlay[key])) invalid.add(key);
				}
			});
			if (invalid.size > 0) reportFailure("overlay-read", true);
			setStoreSync((/** @type {string} */ key, /** @type {unknown} */ value) => {
				if (!invalid.has(key)) push(key, value, me);
			});
		} else {
			reportFailure("overlay-read", true);
		}
	});
}

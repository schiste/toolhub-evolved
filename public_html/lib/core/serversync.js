// SPDX-License-Identifier: GPL-3.0-or-later
/* Production server sync — the client half of the /v1 overlay API.
   On boot, ask the backend who we are. With a real Toolhub session, pull the
   server-side overlay into the localStorage cache (store.js) and register the
   write-through hook so every later mutation is pushed back. Logged out, the
   app stays read-only for write features; we only remember whether OAuth is
   configured so the UI can offer the real sign-in. */
import { backendGetJson, backendPutJson, backendWriteJson, invalidateApiCacheForOfficialWrite } from "./api.js";
import { isJsonArray, isJsonRecord } from "./json.js";
import { readSession, readWriteReply, validOverlayValue } from "./server-payloads.js";
import { setServerUser } from "./session.js";
import { DEMO_KEYS, SOURCE, SYNC_STATUS, demoStore, setStoreSync, withSyncMuted } from "./store.js";

let csrf = "";
let oauthReady = false;
let devLoginReady = false;
let officialWriteReady = false;
// Pushes are serialized on one chain so overlay writes reach the server in
// mutation order (each key's PUT replaces that key's server copy wholesale).
let chain = Promise.resolve();

export function oauthAvailable() {
	return oauthReady;
}

export function devLoginAvailable() {
	return devLoginReady;
}

export function officialWriteAvailable() {
	return officialWriteReady;
}

/** Session CSRF token, for the sign-out form (every other write sends it as a header). */
export function csrfToken() {
	return csrf;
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
	if (!officialWriteReady) {
		throw new Error(csrf ? "Toolhub OAuth grant is required" : "Toolhub sign-in is required");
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
 */
function push(key, value) {
	chain = chain.then(() => backendPutJson(`/v1/overlay/${encodeURIComponent(key)}`, value, csrf));
}

/** @returns {Promise<boolean>} true when a real server session is active */
export async function initServerSync() {
	setStoreSync(null);
	let me;
	try {
		me = readSession(await backendGetJson("/v1/user/"));
	} catch {
		csrf = "";
		oauthReady = false;
		devLoginReady = false;
		officialWriteReady = false;
		setServerUser(null);
		return false; // backend unreachable -> read-only write features
	}
	if (!me) {
		csrf = "";
		officialWriteReady = false;
		// Authentication is resolved now. Protected routes and the shared header
		// must not wait for the optional sign-in-capability request below.
		setServerUser(null);
		// Logged out: learn whether real sign-in is configured, then let the
		// account UI re-render with (or without) the Toolhub OAuth button.
		try {
			/** @type {unknown} */
			const cfg = await backendGetJson("/v1/config/");
			oauthReady = isJsonRecord(cfg) && cfg.oauth === true;
			devLoginReady = isJsonRecord(cfg) && cfg.devLogin === true;
		} catch {
			oauthReady = false;
			devLoginReady = false;
		}
		setServerUser(null);
		return false;
	}
	csrf = me.csrf;
	oauthReady = true;
	devLoginReady = false;
	officialWriteReady = me.officialWrites;
	/** @type {unknown} */
	let overlay;
	try {
		overlay = await backendGetJson("/v1/overlay/");
	} catch {
		overlay = null;
	}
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
		setStoreSync((/** @type {string} */ key, /** @type {unknown} */ value) => {
			if (!invalid.has(key)) push(key, value);
		});
	}
	setServerUser(me.username);
	return true;
}

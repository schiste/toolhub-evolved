// SPDX-License-Identifier: GPL-3.0-or-later
import { saveDeviceValue } from "./device-storage.js";
import { reportFailure } from "./failures.js";
import { isJsonRecord, parseJson } from "./json.js";
import { DEMO_KEYS, mergeOverlay, overlayPrefix, readOverlayRecord } from "./overlay-changes.js";
import { resetCaches } from "./cache-lifetime.js";

/* ---- Evolved feature mode ----------------------------------------------
   Evolved additions are now part of the production surface: official-first
   write paths, local fallback/draft overlays, and Evolved-only backend data.
   The legacy storage key/exported helpers remain as compatibility shims for
   older tests and modules, but there is no user-facing feature toggle. */
export const EXP_KEY = "toolhub-exp";
export function expStored() {
	return true;
}
/** @param {boolean} _on */
export function setExpStored(_on) {
	localStorage.removeItem(EXP_KEY);
}
export function expOn() {
	return true;
}
/** @param {unknown} _on */
export function applyExp(_on) {
	localStorage.removeItem(EXP_KEY);
}

export const SITENOTICE_KEY = "toolhub-sitenotice-dismissed";
export function dismissSiteNotice() {
	saveDeviceValue(SITENOTICE_KEY, "1");
}

/* ---- Account: identity + profile dropdown ------------------------------ */
export const USER = { name: "" };
export const AUTH_KEY = "toolhub-auth";

/* ---- Real server session (production sign-in) ---------------------------
   When the backend reports an authenticated Toolhub session (serversync.js),
   the real username replaces the signed-out state; writes then persist
   server-side instead of only in this browser. */
/**
 * @typedef {Readonly<{username:string,csrf:string,officialWrites:boolean}>} ServerIdentity
 * @typedef {Readonly<
 *   | {phase:"pending"}
 *   | {phase:"guest",oauth:boolean,devLogin:boolean}
 *   | {phase:"hydrating", identity:ServerIdentity}
 *   | {phase:"signed-in", identity:ServerIdentity}
 * >} ServerSession
 */
/** @type {ServerSession} */
let session = { phase: "pending" };

// Each transition replaces the snapshot. Its reference identifies the request
// allowed to complete it, even across sign-out and sign-in as the same user.
export function serverSession() {
	return session;
}
export function serverUserName() {
	return session.phase === "signed-in" ? session.identity.username : null;
}
export function serverSessionResolved() {
	return session.phase === "guest" || session.phase === "signed-in";
}
export function signedIn() {
	return session.phase === "signed-in";
}
/** @type {() => void} */
let authRender = () => {};
/** @param {unknown} fn */
export function setAuthRender(fn) {
	authRender = typeof fn === "function" ? /** @type {() => void} */ (fn) : () => {};
}
/** @param {ServerSession} next */
function publishSession(next, notify = true) {
	const prior = session;
	session = next;
	USER.name = serverUserName() ?? "";
	if (("identity" in prior ? prior.identity : null) !== ("identity" in next ? next.identity : null)) {
		resetCaches("session");
	}
	if (notify) authRender();
}
export function setServerSessionPending() {
	publishSession({ phase: "pending" });
}

// The marker can revoke access across tabs, never grant it. It carries no
// credentials. A fresh nonce distinguishes a later login as the same user.
const OVERLAY_OWNER = "toolhub-overlay-owner:v1";
/** @type {string | null | undefined} */
let ownerMarker;

function readMarker() {
	try {
		return localStorage.getItem(OVERLAY_OWNER);
	} catch {
		reportFailure("overlay-marker");
		return undefined;
	}
}

export function sessionOwnsOverlay() {
	return Boolean(ownerMarker) && ownerMarker === readMarker();
}

/** Remove clean server copies. Keep only the changed rows and tombstones
 * from a pending write. Corrupt records are left intact for recovery.
 * @param {string} username
 */
function retireOverlay(username) {
	const prefix = overlayPrefix(username);
	for (const key of Object.values(DEMO_KEYS)) {
		try {
			const stored = readOverlayRecord(localStorage.getItem(prefix + key));
			if (!stored) continue;
			if (stored.pending?.ids.length) {
				const empty = Array.isArray(stored.value) ? [] : {};
				saveDeviceValue(prefix + key, JSON.stringify(mergeOverlay(key, stored, empty)));
			} else {
				localStorage.removeItem(prefix + key);
			}
		} catch {
			reportFailure("local-storage-write", true);
		}
	}
}

/** @param {string | null} name */
function selectOverlay(name) {
	const previous = readMarker();
	try {
		const record = previous ? parseJson(previous) : null;
		const prior = isJsonRecord(record) && typeof record.name === "string" ? record.name : null;
		if (name === prior) {
			ownerMarker = previous;
			return;
		}
		const marker = name ? JSON.stringify({ name, id: crypto.randomUUID() }) : null;
		if (marker) saveDeviceValue(OVERLAY_OWNER, marker);
		else localStorage.removeItem(OVERLAY_OWNER);
		ownerMarker = marker;
		if (prior) retireOverlay(prior);
	} catch {
		ownerMarker = undefined;
		reportFailure("local-storage-write", true);
	}
}

function guestSession() {
	return Object.freeze({ phase: "guest", oauth: false, devLogin: false });
}

/** Native logout submits the existing form. Do not remount it mid-submit. */
export function retireServerSession() {
	if (!signedIn()) return;
	if (sessionOwnsOverlay()) selectOverlay(null);
	publishSession(guestSession(), false);
}

/** @param {ServerSession} expected */
function currentSession(expected, peerEvent = false) {
	if (session !== expected) return false;
	if (!peerEvent && ownerMarker === undefined) return true;
	if (ownerMarker === readMarker()) return true;
	ownerMarker = undefined;
	publishSession(guestSession());
	return false;
}

/** @param {StorageEvent} event */
export function onSessionStorage(event) {
	if (event.key !== null && event.key !== OVERLAY_OWNER) return false;
	if (currentSession(session, true)) return false;
	return Boolean(readMarker());
}

export function beginServerSession() {
	ownerMarker = readMarker();
	const pending = Object.freeze({ phase: "pending" });
	publishSession(pending, session.phase !== "pending");
	return {
		guest() {
			if (!currentSession(pending)) return null;
			selectOverlay(null);
			const guest = guestSession();
			publishSession(guest);
			return guest;
		},
		/** @param {ServerIdentity} identity */
		hydrate(identity) {
			if (!currentSession(pending)) return null;
			selectOverlay(identity.username);
			if (session !== pending) return null;
			const hydrating = Object.freeze({ phase: "hydrating", identity });
			publishSession(hydrating, false);
			return (/** @type {() => void} */ applyOverlay) => {
				if (!currentSession(hydrating)) return false;
				applyOverlay();
				// A synchronous storage failure listener can start another session.
				if (!currentSession(hydrating)) return false;
				publishSession({ phase: "signed-in", identity });
				return true;
			};
		}
	};
}
/** @param {boolean} _on */
export function setAuth(_on) {
	localStorage.removeItem(AUTH_KEY);
	authRender(); // refresh fav buttons / gated views
}
/**
 * @param {string | null} name
 * @param {{oauth:boolean, devLogin:boolean}} [capabilities]
 */
export function setServerUser(name, capabilities) {
	if (name !== null || sessionOwnsOverlay()) selectOverlay(name);
	publishSession(
		name === null
			? { phase: "guest", oauth: capabilities?.oauth ?? false, devLogin: capabilities?.devLogin ?? false }
			: { phase: "signed-in", identity: { username: name, csrf: "", officialWrites: false } }
	);
}

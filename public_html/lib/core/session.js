// SPDX-License-Identifier: GPL-3.0-or-later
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
	localStorage.setItem(SITENOTICE_KEY, "1");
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
	session = next;
	USER.name = serverUserName() ?? "";
	if (notify) authRender();
}
export function setServerSessionPending() {
	publishSession({ phase: "pending" });
}

export function beginServerSession() {
	const pending = Object.freeze({ phase: "pending" });
	publishSession(pending, session.phase !== "pending");
	return {
		guest() {
			if (session !== pending) return null;
			const guest = Object.freeze({ phase: "guest", oauth: false, devLogin: false });
			publishSession(guest);
			return guest;
		},
		/** @param {ServerIdentity} identity */
		hydrate(identity) {
			if (session !== pending) return null;
			const hydrating = Object.freeze({ phase: "hydrating", identity });
			publishSession(hydrating, false);
			return (/** @type {() => void} */ applyOverlay) => {
				if (session !== hydrating) return false;
				applyOverlay();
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
	publishSession(
		name === null
			? { phase: "guest", oauth: capabilities?.oauth ?? false, devLogin: capabilities?.devLogin ?? false }
			: { phase: "signed-in", identity: { username: name, csrf: "", officialWrites: false } }
	);
}

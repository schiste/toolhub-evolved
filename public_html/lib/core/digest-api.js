// SPDX-License-Identifier: GPL-3.0-or-later
import { backendGetJson, backendWriteJson } from "./api.js";
import { serverWrite } from "./serversync.js";

/** @typedef {"daily" | "weekly" | "monthly"} Cadence */

/** @param {Cadence} cadence @param {number} [page] @param {AbortSignal} [signal] */
export function digestArchive(cadence, page, signal) {
	const query = page === undefined ? "" : `&page=${page}`;
	return backendGetJson(`/v1/digests/?cadence=${encodeURIComponent(cadence)}${query}`, signal);
}

/** @param {Cadence} cadence @param {string} editionKey @param {AbortSignal} [signal] */
export function digestEdition(cadence, editionKey, signal) {
	return backendGetJson(`/v1/digests/${encodeURIComponent(cadence)}/${encodeURIComponent(editionKey)}/`, signal);
}

/** @param {AbortSignal} [signal] */
export function digestSubscriptions(signal) {
	return backendGetJson("/v1/digests/subscriptions/", signal);
}

/** @param {"confirm"|"unsubscribe"} action @param {string} token */
export function redeemSubscriptionToken(action, token) {
	// The signed link authorizes this action even when the recipient is signed out.
	return backendWriteJson("POST", `/v1/digests/subscriptions/${action}/`, { token }, "");
}

/** @param {{channel:FormDataEntryValue|null,cadence:FormDataEntryValue|null,wikiDomain:FormDataEntryValue|null}} settings */
export function subscribeToDigest({ channel, cadence, wikiDomain }) {
	return serverWrite("POST", "/v1/digests/subscriptions/", { channel, cadence, language: "en", wikiDomain });
}

/** @param {string} id */
export function removeDigestSubscription(id) {
	return serverWrite("DELETE", `/v1/digests/subscriptions/${encodeURIComponent(id)}/`);
}

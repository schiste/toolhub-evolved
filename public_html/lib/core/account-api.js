// SPDX-License-Identifier: GPL-3.0-or-later
import { backendGetJson } from "./api.js";
import { serverWrite } from "./serversync.js";

/** @param {AbortSignal} [signal] */
export function accountLinks(signal) {
	return backendGetJson("/v1/me/account-links/", signal);
}

/** @param {string} username */
export function startToolforgeProof(username) {
	return serverWrite("POST", "/v1/me/account-links/toolforge/challenges/", { username });
}

/** @param {import("./server-payloads.js").AccountChallenge} proof @param {string} signature */
export function verifyToolforgeProof({ challengeId, challenge }, signature) {
	return serverWrite("POST", "/v1/me/account-links/toolforge/verify/", { challengeId, challenge, signature });
}

/** @param {AbortSignal} [signal] */
export function profileAndClaims(signal) {
	return Promise.all([backendGetJson("/v1/me/profile/", signal), backendGetJson("/v1/me/claims/", signal)]);
}

/** @param {{bio:string, location:string, websiteUrl:string, avatarUrl:string, links:string[], visibility:"private"|"public"}} profile */
export function saveProfile(profile) {
	return serverWrite("PUT", "/v1/me/profile/", profile);
}

/** @param {AbortSignal} [signal] */
export function exportAccountData(signal) {
	return backendGetJson("/v1/user/export/", signal);
}

export function deleteEvolvedData() {
	return serverWrite("DELETE", "/v1/user/evolved-data/");
}

/** @param {AbortSignal} [signal] */
export function accountTools(signal) {
	return backendGetJson("/v1/me/tools/", signal);
}

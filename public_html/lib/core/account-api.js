// SPDX-License-Identifier: GPL-3.0-or-later
import { backendGetJson } from "./api.js";
import { serverWrite } from "./serversync.js";

export function accountLinks() {
	return backendGetJson("/v1/me/account-links/");
}

/** @param {string} username */
export function startToolforgeProof(username) {
	return serverWrite("POST", "/v1/me/account-links/toolforge/challenges/", { username });
}

/** @param {import("./server-payloads.js").AccountChallenge} proof @param {string} signature */
export function verifyToolforgeProof({ challengeId, challenge }, signature) {
	return serverWrite("POST", "/v1/me/account-links/toolforge/verify/", { challengeId, challenge, signature });
}

export function profileAndClaims() {
	return Promise.all([backendGetJson("/v1/me/profile/"), backendGetJson("/v1/me/claims/")]);
}

/** @param {{bio:string, location:string, websiteUrl:string, avatarUrl:string, links:string[], visibility:"private"|"public"}} profile */
export function saveProfile(profile) {
	return serverWrite("PUT", "/v1/me/profile/", profile);
}

export function exportAccountData() {
	return backendGetJson("/v1/user/export/");
}

export function deleteEvolvedData() {
	return serverWrite("DELETE", "/v1/user/evolved-data/");
}

export function accountTools() {
	return backendGetJson("/v1/me/tools/");
}

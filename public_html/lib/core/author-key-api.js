// SPDX-License-Identifier: GPL-3.0-or-later
import { backendGetJson } from "./api.js";
import { serverWrite } from "./serversync.js";

/** @param {AbortSignal} [signal] */
export function authorKeys(signal) {
	return backendGetJson("/v1/author-keys/", signal);
}

/** @param {string} keyId @param {string} publicKey */
export function registerAuthorKey(keyId, publicKey) {
	return serverWrite("POST", "/v1/author-keys/", { keyId, publicKey });
}

/** @param {string} keyId */
export function revokeAuthorKey(keyId) {
	return serverWrite("DELETE", `/v1/author-keys/${encodeURIComponent(keyId)}/`);
}

/** @param {string} keyId @param {string | Record<string,unknown>} toolinfo */
export function toolinfoSigningPayload(keyId, toolinfo) {
	return serverWrite("POST", "/v1/toolinfo/signing-payload/", { keyId, toolinfo });
}

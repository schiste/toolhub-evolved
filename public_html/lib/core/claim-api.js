// SPDX-License-Identifier: GPL-3.0-or-later
import { backendGetJson } from "./api.js";
import { serverWrite } from "./serversync.js";

/** @param {string} tool */
export function claimOptions(tool) {
	return backendGetJson(`/v1/tools/${encodeURIComponent(tool)}/claim-options/`);
}

/** @param {string} tool @param {{method?:string,authorName?:string,toolinfoUrl?:string}} claim */
export function submitClaim(tool, claim) {
	return serverWrite("POST", `/v1/tools/${encodeURIComponent(tool)}/claims/`, claim);
}

/** @param {string} id */
export function verifyClaim(id) {
	return serverWrite("POST", `/v1/claims/${encodeURIComponent(id)}/verify/`);
}

/** @param {string} id */
export function revokeClaim(id) {
	return serverWrite("DELETE", `/v1/claims/${encodeURIComponent(id)}/`);
}

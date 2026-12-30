// SPDX-License-Identifier: GPL-3.0-or-later
import { backendGetJson } from "./api.js";
import { serverWrite } from "./serversync.js";

/** @param {string} toolName */
function ownerEditPath(toolName) {
	return `/v1/catalog/tools/${encodeURIComponent(toolName)}/owner-edits/`;
}

export function ownedWikiScripts() {
	return backendGetJson("/v1/me/wiki-user-scripts/");
}

/** @param {string} toolName */
export function ownerEditContext(toolName) {
	return backendGetJson(ownerEditPath(toolName));
}

/** @param {string} toolName @param {Record<string, unknown>} patch @param {string} rationale */
export function proposeOwnerEdit(toolName, patch, rationale) {
	return serverWrite("POST", ownerEditPath(toolName), { patch, rationale });
}

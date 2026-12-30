// SPDX-License-Identifier: GPL-3.0-or-later
import { clearApiCache } from "./api.js";
import { officialWrite, serverWrite } from "./serversync.js";
import { clearLocalToolDraft, DEMO_KEYS, demoStore, SYNC_STATUS, toolAnnosMap } from "./store.js";
import { officialAnnotationPayload, officialToolPayload } from "./toolform-contracts.js";

/** @import {ToolFields, AnnotationFields} from "./toolform-contracts.js" */

/** @param {string} name */
function toolPath(name) {
	return `/v1/write/tools/${encodeURIComponent(name)}/`;
}

/** @param {string} name */
export function clearLocalAnnotationDraft(name) {
	const annotations = toolAnnosMap();
	delete annotations[name];
	return demoStore.set(DEMO_KEYS.toolAnnos, annotations);
}

/** @param {string} name @param {boolean} editing @param {ToolFields} fields */
export async function publishTool(name, editing, fields) {
	const result = await officialWrite(
		editing ? "PUT" : "POST",
		editing ? toolPath(name) : "/v1/write/tools/",
		officialToolPayload(name, fields, { includeName: !editing })
	);
	if (result?.result !== SYNC_STATUS.localFallback) {
		clearLocalToolDraft(name);
		clearApiCache();
	}
	return result;
}

/** @param {string} name @param {AnnotationFields} fields */
export async function publishAnnotations(name, fields) {
	const result = await officialWrite("PUT", `${toolPath(name)}annotations/`, officialAnnotationPayload(fields));
	if (result?.result !== SYNC_STATUS.localFallback) {
		clearLocalAnnotationDraft(name);
		clearApiCache();
	}
	return result;
}

/** @param {string} name @param {string} kind */
export async function retryToolPublication(name, kind) {
	const result = await officialWrite("POST", `${toolPath(name)}retry/`, { kind });
	if (result?.result !== SYNC_STATUS.localFallback) {
		if (kind === "annotations") clearLocalAnnotationDraft(name);
		else clearLocalToolDraft(name);
		clearApiCache();
	}
	return result;
}

/** @param {string} name @param {"new"|"edit"|"annotations"} kind */
export function discardToolFallback(name, kind) {
	return officialWrite("DELETE", `${toolPath(name)}fallback/`, { kind });
}

/** @param {string} name */
export async function deleteOfficialTool(name) {
	await officialWrite("DELETE", toolPath(name));
	clearLocalToolDraft(name);
	clearApiCache();
}

/** @param {string} name @param {Record<string, string | string[]>} patch @param {string} rationale */
export function proposeToolCorrection(name, patch, rationale) {
	return serverWrite("POST", `/v1/catalog/tools/${encodeURIComponent(name)}/curations/`, { patch, rationale });
}

// SPDX-License-Identifier: GPL-3.0-or-later
import { clearApiCache } from "./api.js";
import { lifecycleMeta, officialWrite } from "./serversync.js";
import { demoListGet, demoListDelete, demoListSave, SYNC_STATUS } from "./store.js";

/** @typedef {{id:string,title:string,description:string,tools:string[]}} ListDraft */

/** @param {string} id */
function listPath(id) {
	return `/v1/write/lists/${encodeURIComponent(id)}/`;
}

/** @param {ListDraft} work @param {Awaited<ReturnType<typeof officialWrite>>} res */
function storeListResult(work, res) {
	const local = res?.local && typeof res.local === "object" ? res.local : null;
	demoListSave(
		{
			id: String(local?.id || work.id),
			title: local?.title || work.title,
			description: local?.description || work.description,
			tools: Array.isArray(local?.tools) ? local.tools : work.tools
		},
		lifecycleMeta(res)
	);
}

/** Invalidate successful writes even when a newer draft now owns local storage.
 * @param {ListDraft} submitted
 * @param {string} version
 * @param {Awaited<ReturnType<typeof officialWrite>>} res
 * @param {"retry"|"create"|"edit"} action
 */
function finishListPublication(submitted, version, res, action) {
	const fallback = res?.result === SYNC_STATUS.localFallback;
	if (!fallback) clearApiCache();
	if (version === JSON.stringify(demoListGet(submitted.id))) {
		if (fallback || (action !== "retry" && res?.local && typeof res.local === "object")) {
			storeListResult(submitted, res);
		} else if (action !== "edit") {
			demoListDelete(submitted.id);
		}
	}
	return res;
}

/** @param {ListDraft} work */
export async function retryListPublication(work) {
	const submitted = structuredClone(work);
	const version = JSON.stringify(demoListGet(submitted.id));
	const res = await officialWrite("POST", `${listPath(work.id)}retry/`);
	return finishListPublication(submitted, version, res, "retry");
}

/** @param {ListDraft} work @param {boolean} editing */
export async function publishList(work, editing) {
	const submitted = structuredClone(work);
	const version = JSON.stringify(demoListGet(submitted.id));
	const res = await officialWrite(editing ? "PUT" : "POST", editing ? listPath(work.id) : "/v1/write/lists/", {
		clientId: work.id,
		title: work.title,
		description: work.description || null,
		published: true,
		tools: work.tools,
		comment: "Published from Toolhub Evolved"
	});
	return finishListPublication(submitted, version, res, editing ? "edit" : "create");
}

/** @param {string} id */
export async function deleteOfficialList(id) {
	await officialWrite("DELETE", listPath(id));
	clearApiCache();
}

/** @param {string} id */
export function discardListFallback(id) {
	return officialWrite("DELETE", `${listPath(id)}fallback/`);
}

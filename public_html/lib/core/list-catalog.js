// SPDX-License-Identifier: GPL-3.0-or-later
import { cacheRevision } from "./cache-lifetime.js";
import { cardSearchParams } from "./card-search.js";
import { reportFailure } from "./failures.js";
import { apiGet, normalizeList } from "./api.js";
import { isJsonRecord } from "./json.js";
import { listOverview, officialListSource, toolCandidate } from "./tool-normalizer.js";

export async function publicLists() {
	const data = await apiGet("/lists/", { page_size: "30" }).catch(() => {
		reportFailure("list-catalog", true);
		return { results: [] };
	});
	return (data.results || []).filter((list) => isJsonRecord(list)).map((list) => listOverview(list));
}

/** @param {string} id */
function listRecord(id) {
	return apiGet(`/lists/${encodeURIComponent(id)}/`);
}

/** @param {string} id */
export async function publicList(id) {
	const revision = cacheRevision();
	const list = await listRecord(id);
	if (revision !== cacheRevision()) throw new DOMException("Retired list", "AbortError");
	return normalizeList(list);
}

/** @param {string} id */
export async function editableList(id) {
	return officialListSource(id, await listRecord(id));
}

/** @param {string} q */
export async function searchListCandidates(q) {
	const data = await apiGet("/search/tools/", cardSearchParams({ q, page_size: "8" }));
	return (data.results || []).map((tool) => toolCandidate(tool));
}

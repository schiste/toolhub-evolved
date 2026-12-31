// SPDX-License-Identifier: GPL-3.0-or-later
import { cacheRevision } from "./cache-lifetime.js";
import { cardSearchParams } from "./card-search.js";
import { reportFailure } from "./failures.js";
import { isJsonArray, isJsonRecord } from "./json.js";
import { apiCached, apiGet, backendGetJson } from "./api.js";
import { toolBatch } from "./tool-normalizer.js";

/** @typedef {Record<string,unknown>&{name:string}} LocalCandidate */
/** @param {unknown} value @returns {value is LocalCandidate} */
function isCandidate(value) {
	return isJsonRecord(value) && typeof value.name === "string" && value.name !== "";
}

/** @param {unknown} value @param {{field:string}[]} fields */
export function readFacets(value, fields) {
	/** @type {Record<string,Record<string,{meta:{param:string},buckets:{key:string,doc_count:number}[]}>>} */
	const result = {};
	if (!isJsonRecord(value)) return result;
	for (const { field } of fields) {
		const key = `_filter_${field}`;
		const group = value[key];
		const inner = isJsonRecord(group) ? group[field] : null;
		if (
			!isJsonRecord(inner) ||
			!isJsonRecord(inner.meta) ||
			typeof inner.meta.param !== "string" ||
			!isJsonArray(inner.buckets)
		) {
			continue;
		}
		const buckets = inner.buckets.flatMap((bucket) =>
			isJsonRecord(bucket) && typeof bucket.key === "string" && typeof bucket.doc_count === "number"
				? [{ key: bucket.key, doc_count: bucket.doc_count }]
				: []
		);
		result[key] = { [field]: { meta: { param: inner.meta.param }, buckets } };
	}
	return result;
}

/**
 * @param {string} q
 * @returns {Promise<LocalCandidate[]>}
 */
/*
 * Tools registered directly on this site, matching the same query. Canonical
 * Toolhub results come from the local replica; this strip adds only distinct,
 * clearly-provenanced Evolved records.
 */
export async function localCandidates(q) {
	try {
		const data = await backendGetJson(`/v1/search/tools/?q=${encodeURIComponent(q)}`);
		return isJsonArray(data?.results) ? data.results.filter((row) => isCandidate(row)) : [];
	} catch {
		return [];
	}
}

/** @param {URLSearchParams} api */
export function requestSearchFacets(api) {
	const facetParams = new URLSearchParams(api);
	facetParams.delete("page");
	facetParams.delete("page_size");
	facetParams.delete("ordering");

	const facetsWereCached = apiCached("/search/facets/", facetParams);
	const facetsPending = apiGet("/search/facets/", facetParams).catch(() => {
		reportFailure("search-facets");
		return { facets: {} };
	});
	return { facetsWereCached, facetsPending };
}

/** @param {URLSearchParams} filters */
export async function searchToolCards(filters) {
	const revision = cacheRevision();
	const liveData = await apiGet("/search/tools/", cardSearchParams(filters));
	if (revision !== cacheRevision()) throw new DOMException("Retired search", "AbortError");
	const batch = toolBatch();
	return {
		data: { count: liveData.count },
		results: (liveData.results || []).map((tool) => batch.normalizeTool(tool)),
		canonicalFallback: false,
		unavailable: false
	};
}

// SPDX-License-Identifier: GPL-3.0-or-later
import { cardSearchParams } from "./card-search.js";
import { reportFailure } from "./failures.js";
import { isJsonArray, isJsonRecord } from "./json.js";
import { apiGet, backendGetJson, cachedCanonicalTools, paginate } from "./api.js";
import { toolBatch } from "./tool-normalizer.js";
import { isAccountPerson } from "./tool-records.js";
import { seedEvolvedSummaries } from "./signals.js";

/** @typedef {{status: "ready", tools: Tool[]} | {status: "failed"}} PersonalTools */
/** @returns {Promise<PersonalTools>} */
export async function ownToolsForHome() {
	const data = await backendGetJson("/v1/me/tools/");
	if (!data || data.error || (!Array.isArray(data.verified) && !Array.isArray(data.possible))) {
		return { status: "failed" };
	}
	// Shipped with the tools, so the score is present for the first render
	// instead of arriving in a second round trip.
	seedEvolvedSummaries(data.summaries || {});
	const batch = toolBatch();
	const tools = [];
	const seen = new Set();
	const person = isAccountPerson(data.person)
		? data.person
		: data.personId
			? { id: String(data.personId), displayName: String(data.username || "") }
			: undefined;
	for (const item of [
		...(isJsonArray(data.verified) ? data.verified : []),
		...(isJsonArray(data.possible) ? data.possible : [])
	]) {
		if (!isJsonRecord(item) || !isJsonRecord(item.tool)) continue;
		const tool = batch.normalizeTool(item.tool);
		tool.accountRelationships = Array.isArray(item.relationships) ? item.relationships : [];
		tool.accountPerson = person;
		if (seen.has(tool.name)) continue;
		seen.add(tool.name);
		tools.push(tool);
	}
	return { status: "ready", tools };
}

export async function featuredLists() {
	const rawLists = await paginate("/lists/", { featured: "true" }, { pageSize: 30, maxPages: 10 });
	const batch = toolBatch();
	return rawLists.map((list) => batch.normalizeList(list));
}

export async function homeSnapshot() {
	/** @type {Record<string,unknown>|null} */
	const data = await backendGetJson("/v1/home/");
	if (!data || !isJsonArray(data.lists)) return null;
	const batch = toolBatch();
	/** @type {ToolList[]} */
	const lists = data.lists.filter((list) => isJsonRecord(list)).map((list) => batch.normalizeList(list));
	/** @type {Tool[]} */
	const recentTools = (isJsonArray(data.recentTools) ? data.recentTools : [])
		.filter((tool) => isJsonRecord(tool))
		.map((tool) => batch.normalizeTool(tool));
	return {
		lists,
		recentTools,
		summaries: data.summaries,
		endorsements: data.endorsements,
		replica: data.replica
	};
}

/** @param {URLSearchParams} filters */
export async function homeSections(filters) {
	const filtered = filters.toString() !== "";
	const listParams = { featured: "true", page_size: filtered ? "30" : "6" };
	const recentParams = new URLSearchParams(filters);
	recentParams.set("ordering", "-modified_date");
	recentParams.set("page_size", "5");
	const toolParams = new URLSearchParams(filters);
	toolParams.set("page_size", "24");
	// Each section degrades independently (one endpoint down still renders the
	// rest), but a *total* outage must not masquerade as an empty catalog — we
	// count failures and, if nothing loaded at all, rethrow to the error boundary.
	let failures = 0;
	/** @type {Promise<Tool[]> | undefined} */
	let fallback;
	const onFail = () => {
		failures += 1;
		fallback ??= cachedCanonicalTools({ limit: filtered ? 24 : 18 }).catch(() => {
			reportFailure("home-cache");
			return [];
		});
		// Stryker disable next-line ObjectLiteral: `{}` is equivalent to `{ results: [] }` — every consumer reads the value as `.results || []`.
		return { results: [] };
	};
	const [flists, recent, filteredToolsData] = await Promise.all([
		apiGet("/lists/", listParams).catch(onFail),
		apiGet("/search/tools/", cardSearchParams(recentParams)).catch(onFail),
		filtered ? apiGet("/search/tools/", cardSearchParams(toolParams)).catch(onFail) : Promise.resolve(null)
	]);
	// Join the shared fallback before normalizing live records so fresh data
	// wins in the tool index even when the cache responds last.
	const fallbackTools = fallback ? await fallback : [];
	const batch = toolBatch();
	/** @type {ToolList[]} */
	const lists = (flists.results || []).filter((list) => isJsonRecord(list)).map((list) => batch.normalizeList(list));
	const recentTools = (recent.results || []).map((tool) => batch.normalizeTool(tool));
	const filteredTools = (filteredToolsData?.results || []).map((tool) => batch.normalizeTool(tool));
	return {
		lists,
		recentTools,
		filteredTools,
		filtered,
		failures,
		fallbackTools
	};
}

export async function homeReplica() {
	const data = await apiGet("/ui/home/").catch(() => {
		reportFailure("home-replica");
		return { replica: undefined };
	});
	return { replica: data.replica };
}

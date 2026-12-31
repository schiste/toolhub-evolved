// SPDX-License-Identifier: GPL-3.0-or-later
import { cardSearchParams } from "./card-search.js";
import { reportFailure } from "./failures.js";
import { isJsonArray, isJsonRecord } from "./json.js";
import { apiGet, backendGetJson, backendReadTime, cachedCanonicalTools, paginate } from "./api.js";
import { cacheRevision, onCacheReset } from "./cache-lifetime.js";
import { serverSession } from "./session.js";
import { personalToolsCacheGet, personalToolsCacheSet } from "./store.js";
import { readBase, toolBatch } from "./tool-normalizer.js";
import { isAccountPerson } from "./tool-records.js";
import { seedEvolvedSummaries } from "./signals.js";

/** @typedef {{status: "ready", tools: Tool[]} | {status: "failed"}} PersonalTools */
// Signed-in snapshots differ even on signing in again as the same user.
export function homeContext() {
	const session = serverSession();
	const revision = cacheRevision();
	// Boot and capability discovery replace the anonymous session object
	// while the same public request is running. Neither grants account access.
	function current() {
		if (revision !== cacheRevision()) return false;
		const active = serverSession();
		if (session === active) return true;
		return (
			(session.phase === "pending" || session.phase === "guest") &&
			(active.phase === "pending" || active.phase === "guest")
		);
	}
	return { session, current };
}

const PERSONAL_TOOLS_TTL_MS = 30000;
const PERSONAL_RETRY_MS = 30000;
/** @type {{current: () => boolean, rows: Promise<Record<string,unknown>[]|null>} | undefined} */
let personalRequest;
let retryAfter = 0;
onCacheReset(() => {
	personalRequest = undefined;
	retryAfter = 0;
});

/** @param {Record<string, unknown>[]} rows @returns {PersonalTools} */
function personalCards(rows) {
	const batch = toolBatch();
	return { status: "ready", tools: rows.map((row) => batch.readTool(row)) };
}

export function cachedOwnTools() {
	const session = serverSession();
	if (session.phase !== "signed-in") return null;
	const entry = personalToolsCacheGet(session.identity.username);
	if (!entry) return null;
	const now = Date.now();
	return {
		section: personalCards(entry.tools),
		refresh: now - entry.updatedAt > PERSONAL_TOOLS_TTL_MS && now >= retryAfter
	};
}

/** @param {string} username @param {() => boolean} current */
async function fetchPersonalTools(username, current) {
	const path = "/v1/me/tools/";
	const data = await backendGetJson(path);
	if (
		!current() ||
		!data ||
		data.error ||
		(data.username && data.username !== username) ||
		(!isJsonArray(data.verified) && !isJsonArray(data.possible))
	) {
		return null;
	}

	const rows = [];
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
		const { name } = item.tool;
		if (typeof name !== "string" || !name || seen.has(name)) continue;
		seen.add(name);
		rows.push({ ...item.tool, accountRelationships: item.relationships, accountPerson: person });
	}
	// Project before any overlay or card decoration. Neither raw account
	// relationships nor a user's draft spelling belong in the shared INDEX.
	personalToolsCacheSet(
		username,
		rows.map((row) => readBase(row))
	);
	seedEvolvedSummaries(data.summaries || {}, backendReadTime(path));
	return rows;
}

/** @returns {Promise<PersonalTools>} */
export async function ownToolsForHome() {
	const { session, current } = homeContext();
	if (session.phase !== "signed-in" || !session.identity.username) return { status: "failed" };
	if (!personalRequest?.current()) {
		const rows = fetchPersonalTools(session.identity.username, current)
			.catch(() => {
				reportFailure("personal-tools");
				return null;
			})
			.finally(() => {
				if (personalRequest?.rows === rows) personalRequest = undefined;
			});
		personalRequest = { current, rows };
	}
	const rows = await personalRequest.rows;
	if (!current()) return { status: "failed" };
	if (!rows) {
		retryAfter = Date.now() + PERSONAL_RETRY_MS;
		return { status: "failed" };
	}
	return personalCards(rows);
}

export async function featuredLists() {
	const { current } = homeContext();
	const rawLists = await paginate("/lists/", { featured: "true" }, { pageSize: 30, maxPages: 10 });
	if (!current()) return [];
	const batch = toolBatch();
	return rawLists.map((list) => batch.normalizeList(list));
}

export async function homeSnapshot() {
	const { current } = homeContext();
	/** @type {Record<string,unknown>|null} */
	const data = await backendGetJson("/v1/home/");
	if (!current() || !data || !isJsonArray(data.lists)) return null;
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
		updatedAt: backendReadTime("/v1/home/"),
		endorsements: data.endorsements,
		replica: data.replica
	};
}

/** @param {URLSearchParams} filters */
export async function homeSections(filters) {
	const { current } = homeContext();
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
		if (!current()) return { results: [] };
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
	if (!current()) throw new DOMException("Catalog changed", "AbortError");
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

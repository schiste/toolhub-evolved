// SPDX-License-Identifier: GPL-3.0-or-later
import { readRelationships } from "./tool-records.js";
import { isJsonRecord, isJsonArray } from "./json.js";
import { backendGetJson } from "./api.js";
import { toolBatch } from "./tool-normalizer.js";

/** @param {unknown} value @returns {value is Record<string,unknown> & {id?:string,slug?:string}} */
function hasIdentityFields(value) {
	return (
		isJsonRecord(value) &&
		(value.id === undefined || typeof value.id === "string") &&
		(value.slug === undefined || typeof value.slug === "string")
	);
}

/** @param {unknown} value @returns {value is {namespace?:string,value?:string}} */
function isIdentifier(value) {
	return (
		isJsonRecord(value) &&
		(value.namespace === undefined || typeof value.namespace === "string") &&
		(value.value === undefined || typeof value.value === "string")
	);
}

/** @param {unknown} value @returns {value is {id?:string,slug?:string,displayName?:string,identifiers?:{namespace?:string,value?:string}[],relationships?:unknown[]}} */
function isPublicPerson(value) {
	return (
		hasIdentityFields(value) &&
		(value.displayName === undefined || typeof value.displayName === "string") &&
		(value.identifiers === undefined ||
			(isJsonArray(value.identifiers) && value.identifiers.every((item) => isIdentifier(item)))) &&
		(value.relationships === undefined || isJsonArray(value.relationships))
	);
}

/** @param {string} toolName @param {AbortSignal} [signal] */
export async function peopleForTool(toolName, signal) {
	const data = await backendGetJson(`/v1/people/tools/${encodeURIComponent(toolName)}/`, signal);
	if (!data) return null;
	const people = data.people ?? [];
	const unresolvedAttributions = data.unresolvedAttributions ?? [];
	if (!isJsonArray(people) || !isJsonArray(unresolvedAttributions)) throw new TypeError("Invalid people summary");
	return { ...data, people: people.filter((person) => isPublicPerson(person)), unresolvedAttributions };
}

/** @param {string} publicId @param {{toolPage?: number, toolPageSize?: number}} [options] @param {AbortSignal} [signal] */
export function personById(publicId, options = {}, signal) {
	const params = new URLSearchParams();
	if (options.toolPage && options.toolPage > 1) params.set("tool_page", String(options.toolPage));
	if (options.toolPageSize) params.set("tool_page_size", String(options.toolPageSize));
	return backendGetJson(
		`/v1/people/${encodeURIComponent(publicId)}/${params.size > 0 ? `?${params}` : ""}`,
		signal
	).then((data) => (hasIdentityFields(data) ? data : null));
}

/**
 * @typedef {{q?: string, page?: number, pageSize?: number, role?: string, verification?: string, activity?: string, project?: string, ordering?: string, contributor?: string}} PeopleDirectorySearch
 */

/** @param {PeopleDirectorySearch} search */
function directoryParams(search) {
	const params = new URLSearchParams();
	if (search.q) params.set("q", search.q);
	if (search.page && search.page > 1) params.set("page", String(search.page));
	if (search.pageSize) params.set("page_size", String(search.pageSize));
	for (const key of ["role", "verification", "activity", "project", "ordering", "contributor"]) {
		const value = search[/** @type {keyof PeopleDirectorySearch} */ (key)];
		if (value) params.set(key, String(value));
	}
	return params;
}

/** @param {unknown} value */
export function directoryRows(value) {
	return isJsonArray(value) ? value.filter((row) => isJsonRecord(row)) : [];
}

/** @param {unknown} value */
function directorySection(value) {
	const section = isJsonRecord(value) ? value : {};
	return {
		count: Number(section.count) || 0,
		results: directoryRows(section.results),
		truncated: Boolean(section.truncated)
	};
}

/**
 * Search the public community directory without exposing its backing projections.
 * @param {PeopleDirectorySearch|string} [search]
 * @param {AbortSignal} [signal]
 */
export async function searchCommunity(search = {}, signal) {
	const options = typeof search === "string" ? { q: search } : search;
	const params = directoryParams(options);
	const data = await backendGetJson(`/v1/community/${params.size > 0 ? `?${params}` : ""}`, signal);
	if (!data) throw new Error("Community directory unavailable");
	const primaryResults = directoryRows(isJsonArray(data.primaryResults) ? data.primaryResults : data.results);
	return {
		results: primaryResults,
		primaryResults,
		relatedTools: directorySection(data.relatedTools),
		unresolvedEvidence: directorySection(data.unresolvedEvidence),
		otherMatches: directorySection(data.otherMatches),
		count: Number.isFinite(Number(data.count)) ? Number(data.count) : primaryResults.length,
		totalCount: Number.isFinite(Number(data.totalCount)) ? Number(data.totalCount) : primaryResults.length,
		counts: isJsonRecord(data.counts)
			? data.counts
			: {
					people: 0,
					accounts: 0,
					tools: 0,
					otherToolMatches: 0,
					unresolvedAttributions: 0,
					foldedUnresolvedAttributions: 0
				},
		page: Number(data.page) || 1,
		pageSize: Number(data.pageSize) || options.pageSize || 24,
		pageCount: Number(data.pageCount) || 1,
		next: data.next || null,
		previous: data.previous || null,
		truncated: Boolean(data.truncated),
		accountSync: isJsonRecord(data.accountSync) ? data.accountSync : { status: "unavailable", complete: false }
	};
}

/**
 * Ask the backend to resolve a legacy /by/{name} route under identity policy.
 * @param {string} query
 * @param {{context?: "attribution"}} [options]
 * @param {AbortSignal} [signal]
 */
export function resolvePersonHandle(query, options = {}, signal) {
	const params = new URLSearchParams({ handle: query });
	if (options.context) params.set("context", options.context);
	return backendGetJson(`/v1/people/resolve/?${params}`, signal).then((data) => {
		if (!data) return null;
		const person = data.person;
		return {
			...data,
			status: data.status,
			candidates: directoryRows(data.candidates),
			unresolvedAttributions: directoryRows(data.unresolvedAttributions),
			person: hasIdentityFields(person) && typeof person.id === "string" ? { ...person, id: person.id } : null
		};
	});
}

/**
 * Compatibility helper for callers that only understand resolved-or-null.
 * @param {string} query
 */
export async function personByHandle(query) {
	const resolution = await resolvePersonHandle(query);
	return resolution?.status === "resolved" && resolution.person?.id ? personById(resolution.person.id) : null;
}

/** @param {unknown} person */
export function toolsForPerson(person) {
	const tools = isJsonRecord(person) ? person.tools : null;
	const rows = directoryRows(isJsonRecord(tools) ? tools.results : tools);
	const batch = toolBatch();
	return rows
		.filter((row) => typeof row.name === "string" && row.name)
		.map((row) => {
			const summary = isJsonRecord(row.summary) ? row.summary : {};
			const tool = batch.normalizeTool({
				name: row.name,
				title: row.name,
				description: "",
				origin: "profile_relationship",
				...summary
			});
			return {
				...tool,
				personRelationships: readRelationships(row.relationships),
				profileSummaryStatus:
					typeof row.summaryStatus === "string" && row.summaryStatus
						? row.summaryStatus
						: summary._missingCanonical
							? "missing"
							: "available"
			};
		});
}

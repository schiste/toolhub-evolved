// SPDX-License-Identifier: GPL-3.0-or-later
import { cardSearchParams } from "./card-search.js";
import { reportFailure } from "./failures.js";
import { paginate } from "./api.js";
import { toolBatch } from "./tool-normalizer.js";
import { normStr } from "./util.js";

/** @param {{ url?: string | null, wikiUsername?: string | null } | null | undefined} profile */
export function authorProfileUrl(profile) {
	if (profile && profile.url) return profile.url;
	if (profile && profile.wikiUsername) {
		return `https://meta.wikimedia.org/wiki/User:${encodeURIComponent(profile.wikiUsername)}`;
	}
	return null;
}

/**
 * @param {string} requestedName
 * @param {Tool[]} tools
 */
function entryFromTools(requestedName, tools) {
	const key = normStr(requestedName);
	/** @type {{ name: string, tools: Tool[], profile: { url?: string, wikiUsername?: string } }} */
	const entry = { name: requestedName, tools, profile: {} };
	for (const tool of tools) {
		for (const author of tool.authorObjs) {
			if (normStr(author.name) !== key) continue;
			entry.name = author.name || requestedName;
			if (!entry.profile.url && author.url) entry.profile.url = author.url;
			if (!entry.profile.wikiUsername && author.wikiUsername) entry.profile.wikiUsername = author.wikiUsername;
		}
	}
	return entry;
}

/** @param {string} name */
export async function toolsByAuthor(name) {
	const tools = await paginate(
		"/search/tools/",
		Object.fromEntries(cardSearchParams({ author__term: name, ordering: "-score" })),
		{ pageSize: 100, maxPages: 50, createMapper: () => toolBatch().normalizeTool }
	).catch(() => {
		reportFailure("author-index");
		return [];
	});
	return entryFromTools(name, tools);
}

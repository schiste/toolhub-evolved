// SPDX-License-Identifier: GPL-3.0-or-later
// cspell:ignore openhub pedia versity
import { isJsonArray, isJsonRecord } from "./json.js";
import { TOOLINFO_SCHEMA_VERSION, TOOLINFO_TOOL_TYPES } from "./toolinfo-docs.js";

/** @typedef {{ name: string, wiki_username?: string, developer_username?: string, email?: string, url?: string }} ToolinfoAuthor */

export const CORE_TOOLINFO_FIELDS = [
	"_schema",
	"_language",
	"name",
	"title",
	"subtitle",
	"description",
	"url",
	"url_alternates",
	"author",
	"repository",
	"openhub_id",
	"bot_username",
	"deprecated",
	"replaced_by",
	"experimental",
	"for_wikis",
	"icon",
	"license",
	"sponsor",
	"available_ui_languages",
	"technology_used",
	"tool_type",
	"api_url",
	"developer_docs_url",
	"user_docs_url",
	"feedback_url",
	"privacy_policy_url",
	"translate_url",
	"bugtracker_url",
	"keywords"
];

const URL_FIELDS = ["url", "repository", "replaced_by", "icon", "api_url", "translate_url", "bugtracker_url"];
const MULTILINGUAL_URL_FIELDS = ["developer_docs_url", "user_docs_url", "feedback_url", "privacy_policy_url"];
const STRING_LIMITS = {
	_schema: 32,
	_language: 16,
	name: 255,
	title: 255,
	subtitle: 255,
	description: 65535,
	openhub_id: 255,
	bot_username: 255,
	license: 255,
	tool_type: 32,
	keywords: 2047
};
const LANGUAGE_PATTERN = /^(x-.*|[A-Za-z]{2,3}(-.*)?)$/;
const WIKI_PATTERN =
	/^(\*|(.*)?\.?(mediawiki|wiktionary|wiki(pedia|quote|books|source|news|versity|data|voyage|media))\.org)$/i;

/** @param {unknown} value */
function clean(value) {
	return String(value ?? "").trim();
}

/** @param {unknown} value */
function list(value) {
	if (isJsonArray(value)) return value.map((item) => clean(item)).filter(Boolean);
	const scalar = clean(value);
	return scalar ? [scalar] : [];
}

/** @param {unknown} value */
function httpUrl(value) {
	try {
		const parsed = new URL(clean(value));
		return parsed.protocol === "http:" || parsed.protocol === "https:";
	} catch {
		return false;
	}
}

/** @param {unknown} value @returns {ToolinfoAuthor | null} */
function person(value) {
	const raw = typeof value === "string" ? { name: value } : value;
	if (!isJsonRecord(raw) || typeof raw.name !== "string" || !raw.name.trim()) return null;
	/** @type {ToolinfoAuthor} */
	const result = { name: raw.name.trim() };
	/** @type {Array<keyof ToolinfoAuthor>} */
	const optional = ["wiki_username", "developer_username", "email", "url"];
	for (const field of optional) {
		const fieldValue = typeof raw[field] === "string" ? raw[field].trim() : "";
		if (fieldValue) result[field] = fieldValue;
	}
	return result;
}

/** @param {unknown} value @returns {ToolinfoAuthor[]} */
export function normalizeToolinfoAuthors(value) {
	const values = isJsonArray(value) ? value : value ? [value] : [];
	/** @type {ToolinfoAuthor[]} */
	const authors = [];
	for (const item of values) {
		const author = person(item);
		if (author) authors.push(author);
	}
	return authors;
}

/** @param {string} projectName */
export function toolforgeToolinfoName(projectName) {
	const project = clean(projectName).replace(/^toolforge-/i, "");
	return project ? `toolforge-${project}` : "";
}

/** @param {string} projectName */
function projectTitle(projectName) {
	return clean(projectName)
		.split(/[-_]+/)
		.filter(Boolean)
		.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
		.join(" ");
}

/**
 * @returns {Record<string,unknown> & {name:string, title:string, url:string, description:string, author: ToolinfoAuthor[], for_wikis:string[], available_ui_languages:string[], sponsor:string[], technology_used:string[]}}
 * @param {Record<string,unknown>} record
 * @param {{ projectName?: string, displayName?: string, wikiUsername?: string, developerUsernames?: string[], identityVerified?: boolean, isAuthor?: boolean }} [context]
 */
export function prefillToolinfo(record = {}, context = {}) {
	const projectName = clean(context.projectName);
	/** @type {Record<string,unknown>} */
	const core = {};
	for (const field of CORE_TOOLINFO_FIELDS) {
		if (record[field] !== undefined && record[field] !== null && record[field] !== "") {
			core[field] = structuredClone(record[field]);
		}
	}
	const name = projectName ? toolforgeToolinfoName(projectName) : clean(record.name);
	const wikis = list(record.for_wikis);
	const languages = list(record.available_ui_languages);
	const authors = normalizeToolinfoAuthors(record.author);
	const result = {
		...core,
		_schema: TOOLINFO_SCHEMA_VERSION,
		_language: clean(record._language) || "en",
		name,
		title: clean(record.title) || projectTitle(projectName || name),
		description: clean(record.description),
		url: clean(record.url) || (projectName ? `https://${projectName}.toolforge.org/` : ""),
		for_wikis: wikis.length === 0 && projectName ? ["*"] : wikis,
		available_ui_languages: languages.length > 0 ? languages : ["en"],
		sponsor: list(record.sponsor),
		technology_used: list(record.technology_used),
		keywords: isJsonArray(record.keywords) ? list(record.keywords).join(", ") : clean(record.keywords),
		author: authors
	};
	const displayName = clean(context.displayName);
	const wikiUsername = clean(context.wikiUsername);
	const developerUsernames = list(context.developerUsernames);
	const developerUsername = developerUsernames.length === 1 ? developerUsernames[0] : "";
	const identityTokens = new Set(
		[displayName, wikiUsername, ...developerUsernames].map((item) => item.toLowerCase()).filter(Boolean)
	);
	let ownAuthor = context.identityVerified
		? authors.find((author) =>
				[author.name, author.wiki_username, author.developer_username]
					.map((item) => clean(item).toLowerCase())
					.some((item) => identityTokens.has(item))
			)
		: undefined;
	if (!ownAuthor && authors.length === 0 && displayName && context.identityVerified && context.isAuthor) {
		ownAuthor = { name: displayName };
		authors.push(ownAuthor);
	}
	if (ownAuthor) {
		if (wikiUsername && !ownAuthor.wiki_username) ownAuthor.wiki_username = wikiUsername;
		if (developerUsername && !ownAuthor.developer_username) ownAuthor.developer_username = developerUsername;
	}
	return result;
}

/** @param {unknown} value */
export function formatMultilingualUrls(value) {
	if (isJsonArray(value)) {
		return value
			.map((item) => (isJsonRecord(item) ? `${clean(item.language)} | ${clean(item.url)}` : clean(item)))
			.filter(Boolean)
			.join("\n");
	}
	return clean(value);
}

/** @param {string} value @param {{ alwaysArray?: boolean }} [options] */
export function parseMultilingualUrls(value, options = {}) {
	const lines = String(value || "")
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);
	const first = lines[0];
	if (first === undefined) return "";
	if (lines.length === 1 && !first.includes("|")) {
		return options.alwaysArray ? [{ language: "en", url: first }] : first;
	}
	return lines.map((line) => {
		const separator = line.indexOf("|");
		return separator < 0
			? { language: "en", url: line }
			: { language: line.slice(0, separator).trim(), url: line.slice(separator + 1).trim() };
	});
}

/** @param {Record<string,unknown>} values */
export function buildToolinfo(values) {
	/** @type {Record<string,unknown>} */
	const result = {};
	for (const field of CORE_TOOLINFO_FIELDS) {
		const value = values[field];
		const empty =
			value === undefined || value === null || value === "" || (isJsonArray(value) && value.length === 0);
		if (!empty) result[field] = value;
	}
	result._schema = TOOLINFO_SCHEMA_VERSION;
	result._language = clean(values._language) || "en";
	result.name = clean(values.name);
	result.title = clean(values.title);
	result.description = clean(values.description);
	result.url = clean(values.url);
	const authors = normalizeToolinfoAuthors(values.author);
	if (authors.length > 0) result.author = authors;
	else delete result.author;
	if (!values.deprecated) delete result.replaced_by;
	if (!values.deprecated) delete result.deprecated;
	if (!values.experimental) delete result.experimental;
	return result;
}

/** @param {unknown} value */
function multilingualUrls(value) {
	return isJsonArray(value) ? value : value ? [value] : [];
}

/** @param {Record<string,unknown>} value @param {{ projectName?: string }} context */
function basicErrors(value, context) {
	const errors = [];
	for (const field of ["name", "title", "description", "url"]) {
		if (!clean(value[field])) {
			errors.push(`${field} is required.`);
		}
	}
	if (context.projectName && value.name !== toolforgeToolinfoName(context.projectName)) {
		errors.push(`name must be ${toolforgeToolinfoName(context.projectName)} for this Toolforge project.`);
	}
	for (const [field, limit] of Object.entries(STRING_LIMITS)) {
		if (clean(value[field]).length > limit) {
			errors.push(`${field} must be ${limit} characters or fewer.`);
		}
	}
	return errors;
}

/** @param {Record<string,unknown>} value */
function urlErrors(value) {
	const errors = [];
	for (const field of URL_FIELDS) {
		if (value[field] && !httpUrl(value[field])) {
			errors.push(`${field} must be an http(s) URL.`);
		}
		if (clean(value[field]).length > 2047) {
			errors.push(`${field} must be 2047 characters or fewer.`);
		}
	}
	for (const field of ["url_alternates", ...MULTILINGUAL_URL_FIELDS]) {
		if (field === "url_alternates" && value[field] && !isJsonArray(value[field])) {
			errors.push("url_alternates must be an array of language and URL objects.");
		}
		for (const item of multilingualUrls(value[field])) {
			const url = isJsonRecord(item) ? item.url : item;
			const language = isJsonRecord(item) ? item.language : "";
			if (!httpUrl(url)) {
				errors.push(`${field} contains an invalid URL.`);
			}
			if (clean(url).length > 2047) {
				errors.push(`${field} contains a URL longer than 2047 characters.`);
			}
			if (language && !LANGUAGE_PATTERN.test(clean(language))) {
				errors.push(`${field} contains an invalid language code.`);
			}
			if (clean(language).length > 16) {
				errors.push(`${field} contains a language code longer than 16 characters.`);
			}
		}
	}
	if (value.icon && !/^https:\/\/commons\.wikimedia\.org\/wiki\/File:.+\..+$/.test(clean(value.icon))) {
		errors.push("icon must be a Wikimedia Commons File: page URL.");
	}
	return errors;
}

/** @param {Record<string,unknown>} value */
function classificationErrors(value) {
	const errors = [];
	if (value.tool_type && (typeof value.tool_type !== "string" || !TOOLINFO_TOOL_TYPES.includes(value.tool_type))) {
		errors.push("tool_type is not supported by schema 1.2.2.");
	}
	for (const wiki of list(value.for_wikis)) {
		if (!WIKI_PATTERN.test(wiki)) {
			errors.push(`for_wikis contains an invalid target: ${wiki}.`);
		}
		if (wiki.length > 255) {
			errors.push("for_wikis values must be 255 characters or fewer.");
		}
	}
	if (!LANGUAGE_PATTERN.test(clean(value._language || "en"))) {
		errors.push(`Invalid record language code: ${value._language}.`);
	}
	for (const language of list(value.available_ui_languages)) {
		if (language !== "*" && !LANGUAGE_PATTERN.test(clean(language))) {
			errors.push(`Invalid language code: ${language}.`);
		}
	}
	for (const field of ["sponsor", "technology_used"]) {
		for (const item of list(value[field])) {
			if (item.length > 255) {
				errors.push(`${field} values must be 255 characters or fewer.`);
			}
		}
	}
	return errors;
}

/** @param {Record<string,unknown>} value */
function authorErrors(value) {
	const errors = [];
	/** @type {Array<keyof ToolinfoAuthor>} */
	const fields = ["name", "wiki_username", "developer_username", "email"];
	for (const author of normalizeToolinfoAuthors(value.author)) {
		for (const field of fields) {
			if (clean(author[field]).length > 255) {
				errors.push(`Author ${field} for ${author.name} must be 255 characters or fewer.`);
			}
		}
		if (author.url && !httpUrl(author.url)) {
			errors.push(`Author URL for ${author.name} is invalid.`);
		}
		if (clean(author.url).length > 2047) {
			errors.push(`Author URL for ${author.name} must be 2047 characters or fewer.`);
		}
		if (author.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(author.email)) {
			errors.push(`Author email for ${author.name} is invalid.`);
		}
	}
	return errors;
}

/** @param {Record<string,unknown>} value @param {{ projectName?: string }} [context] */
export function validateToolinfo(value, context = {}) {
	return [
		...new Set([
			...basicErrors(value, context),
			...urlErrors(value),
			...classificationErrors(value),
			...authorErrors(value)
		])
	];
}

/** @param {Record<string,unknown>} value */
export function toolinfoJson(value) {
	return `${JSON.stringify(buildToolinfo(value), null, 2)}\n`;
}

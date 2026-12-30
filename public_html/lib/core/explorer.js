// SPDX-License-Identifier: GPL-3.0-or-later
import { reportFailure } from "./failures.js";
import { parseJson } from "./json.js";
import { t } from "./i18n.js";
import { apiGetResponse, apiGet } from "./api.js";

export async function catalogEndpoints() {
	const root = await apiGet("/").catch(() => {
		reportFailure("catalog-endpoints", true);
		return {};
	});
	return Object.keys(root)
		.filter((path) => path.startsWith("/v1/catalog/"))
		.sort();
}

const TOOLHUB_API_BASE = "https://toolhub.wikimedia.org/api";
const CATALOG_API_BASE = "/v1/catalog";
const SAFE_RESPONSE_HEADERS = [
	"cache-control",
	"content-type",
	"etag",
	"last-modified",
	"server-timing",
	"x-toolhub-evolved-cache",
	"x-toolhub-evolved-upstream",
	"x-toolhub-evolved-source"
];

/**
 * @typedef {object} ApiExplorerField
 * @property {string} name
 * @property {string} label
 * @property {"path" | "query"} kind
 * @property {string} [queryName]
 * @property {string} [defaultValue]
 * @property {string} [placeholder]
 * @property {string} [hint]
 * @property {boolean} [required]
 */
/**
 * @typedef {object} ApiExplorerEndpoint
 * @property {string} id
 * @property {string} title
 * @property {string} description
 * @property {string} pathTemplate
 * @property {"toolhub" | "same-origin"} [origin]
 * @property {ApiExplorerField[]} fields
 */
/**
 * @typedef {object} ApiExplorerRequest
 * @property {string} method
 * @property {string} path
 * @property {string} proxyUrl
 * @property {string} canonicalUrl
 * @property {string} curlProxy
 * @property {string} curlCanonical
 * @property {string} fetchExample
 */
/**
 * @typedef {object} ApiExplorerResult
 * @property {boolean} ok
 * @property {number | null} status
 * @property {string} statusText
 * @property {number} durationMs
 * @property {ApiExplorerRequest} request
 * @property {Record<string, string>} headers
 * @property {string} bodyText
 * @property {string} [error]
 */

export const API_EXPLORER_ENDPOINTS = /** @type {ApiExplorerEndpoint[]} */ ([
	{
		id: "search-tools",
		title: t("apiExplorer.searchTools", "Search tools"),
		description: t("apiExplorer.searchToolsDesc", "Search the local Toolhub replica with a small result page."),
		pathTemplate: `${CATALOG_API_BASE}/search/tools/`,
		fields: [
			{
				name: "q",
				label: t("apiExplorer.query", "Search query"),
				kind: "query",
				defaultValue: "wikidata",
				placeholder: "wikidata"
			},
			{
				name: "page_size",
				label: t("apiExplorer.pageSize", "Page size"),
				kind: "query",
				defaultValue: "5",
				placeholder: "5"
			}
		]
	},
	{
		id: "tool-detail",
		title: t("apiExplorer.toolDetail", "Tool detail"),
		description: t("apiExplorer.toolDetailDesc", "Read one canonical Toolhub tool record by stable name."),
		pathTemplate: `${CATALOG_API_BASE}/tools/{name}/`,
		fields: [
			{
				name: "name",
				label: t("apiExplorer.toolName", "Tool name"),
				kind: "path",
				defaultValue: "quickstatements",
				placeholder: "quickstatements",
				required: true
			}
		]
	},
	{
		id: "tool-people",
		title: t("apiExplorer.toolPeople", "People and relationships"),
		description: t(
			"apiExplorer.toolPeopleDesc",
			"Read deduplicated people and typed author and maintainer relationships for one tool."
		),
		pathTemplate: "/v1/people/tools/{name}/",
		origin: "same-origin",
		fields: [
			{
				name: "name",
				label: t("apiExplorer.toolName", "Tool name"),
				kind: "path",
				defaultValue: "quickstatements",
				placeholder: "quickstatements",
				required: true
			}
		]
	},
	{
		id: "lists",
		title: t("apiExplorer.lists", "Lists"),
		description: t("apiExplorer.listsDesc", "Browse published Toolhub lists."),
		pathTemplate: `${CATALOG_API_BASE}/lists/`,
		fields: [
			{
				name: "page_size",
				label: t("apiExplorer.pageSize", "Page size"),
				kind: "query",
				defaultValue: "6",
				placeholder: "6"
			}
		]
	},
	{
		id: "recent",
		title: t("apiExplorer.recent", "Recent changes"),
		description: t("apiExplorer.recentDesc", "Read recent Toolhub catalog activity."),
		pathTemplate: `${CATALOG_API_BASE}/recent/`,
		fields: [
			{
				name: "page_size",
				label: t("apiExplorer.pageSize", "Page size"),
				kind: "query",
				defaultValue: "10",
				placeholder: "10"
			}
		]
	},
	{
		id: "health",
		title: t("apiExplorer.catalogHealth", "Catalog health"),
		description: t("apiExplorer.catalogHealthDesc", "Read the generation and freshness of the local catalog."),
		pathTemplate: `${CATALOG_API_BASE}/health/`,
		origin: "same-origin",
		fields: []
	},
	{
		id: "schema",
		title: t("apiExplorer.schema", "OpenAPI schema"),
		description: t("apiExplorer.schemaDesc", "Fetch the OpenAPI schema for public Evolved catalog reads."),
		pathTemplate: `${CATALOG_API_BASE}/schema/`,
		origin: "same-origin",
		fields: []
	}
]);

/** @param {string} id */
export function endpointById(id) {
	return API_EXPLORER_ENDPOINTS.find((endpoint) => endpoint.id === id) || null;
}

/**
 * @param {ApiExplorerField} field
 * @param {Record<string, string>} values
 */
function fieldValue(field, values) {
	return String(values[field.name] ?? field.defaultValue ?? "").trim();
}

/** @param {string} path @param {ApiExplorerEndpoint} endpoint */
function canonicalUrl(path, endpoint) {
	if (endpoint.origin === "same-origin") return path;
	return `${TOOLHUB_API_BASE}${path.slice(CATALOG_API_BASE.length)}`;
}

/** @param {string} value */
function shellQuote(value) {
	return `'${value.replaceAll("'", "'\\''")}'`;
}

/**
 * @param {ApiExplorerEndpoint} endpoint
 * @param {Record<string, string>} [values]
 * @returns {ApiExplorerRequest}
 */
export function buildExplorerRequest(endpoint, values = {}) {
	let path = endpoint.pathTemplate;
	const params = new URLSearchParams();
	for (const field of endpoint.fields) {
		const value = fieldValue(field, values);
		if (field.kind === "path") {
			if (!value && field.required) {
				throw new Error(t("apiExplorer.requiredField", "$1 is required.", field.label));
			}
			path = path.replaceAll(`{${field.name}}`, encodeURIComponent(value));
		} else if (value) {
			params.set(field.queryName || field.name, value);
		}
	}
	const qs = params.toString();
	const fullPath = `${path}${qs ? `?${qs}` : ""}`;
	const canonical = canonicalUrl(fullPath, endpoint);
	const local = new URL(fullPath, window.location.origin).href;
	return {
		method: "GET",
		path: fullPath,
		proxyUrl: fullPath,
		canonicalUrl: canonical,
		curlProxy: `curl -H 'Accept: application/json' ${shellQuote(local)}`,
		curlCanonical: `curl -H 'Accept: application/json' ${shellQuote(canonical)}`,
		fetchExample: `const response = await fetch(${JSON.stringify(fullPath)}, { headers: { Accept: "application/json" } });\nconst data = await response.json();`
	};
}

/**
 * @param {Headers} headers
 * @returns {Record<string, string>}
 */
function safeHeaders(headers) {
	const out = /** @type {Record<string, string>} */ ({});
	for (const name of SAFE_RESPONSE_HEADERS) {
		const value = headers.get(name);
		if (value) out[name] = value;
	}
	return out;
}

/** @param {string} text */
export function formatJsonText(text) {
	try {
		return JSON.stringify(parseJson(text), null, 2);
	} catch {
		return text;
	}
}

/**
 * @param {ApiExplorerEndpoint} endpoint
 * @param {Record<string, string>} values
 * @param {(url: string) => Promise<Response>} [requester]
 * @param {() => number} [now]
 * @param {AbortSignal} [signal]
 * @returns {Promise<ApiExplorerResult>}
 */
export async function runExplorerRequest(endpoint, values, requester, now = () => performance.now(), signal) {
	const request = buildExplorerRequest(endpoint, values);
	const start = now();
	try {
		const { response, body } = await apiGetResponse(request.proxyUrl, { signal }, "text", requester);
		const bodyText = formatJsonText(body);
		return {
			ok: response.ok,
			status: response.status,
			statusText: response.statusText || (response.ok ? "OK" : "Error"),
			durationMs: Math.max(0, Math.round(now() - start)),
			request,
			headers: safeHeaders(response.headers),
			bodyText
		};
	} catch (error) {
		return {
			ok: false,
			status: null,
			statusText: t("apiExplorer.networkError", "Network error"),
			durationMs: Math.max(0, Math.round(now() - start)),
			request,
			headers: {},
			bodyText: "",
			error: String((error && /** @type {{ message?: unknown }} */ (error).message) || error)
		};
	}
}

/**
 * @param {ApiExplorerEndpoint} endpoint
 * @param {Record<string, string>} values
 * @param {AbortSignal} signal
 */
export function previewExplorerRequest(endpoint, values, signal) {
	return runExplorerRequest(endpoint, values, undefined, undefined, signal);
}

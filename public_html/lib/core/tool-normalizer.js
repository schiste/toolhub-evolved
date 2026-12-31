// SPDX-License-Identifier: GPL-3.0-or-later
import { isJsonArray, isJsonRecord } from "./json.js";
import { readRelationships, readRelationshipPeople, isAccountPerson } from "./tool-records.js";
import { hasValue } from "./util.js";
import { localizedField, t } from "./i18n.js";
import { USER } from "./session.js";
import { toolEditsMap, toolAnnosMap, toolNewMap } from "./store.js";

/* Tool domain normalization is intentionally independent from network and
   cache transport. Every caller gets the same compact shape and overlay rules. */
const INDEX_LIMIT = 512;
/** Preserve the public null-prototype dictionary and direct named invalidation.
 * Track order separately because integer-like tool names enumerate numerically.
 * @type {Set<string | symbol>}
 */
const toolIndexOrder = new Set();
/** @type {Record<string, Tool>} */
export const INDEX = new Proxy(Object.create(null), {
	set(target, key, value) {
		toolIndexOrder.delete(key);
		toolIndexOrder.add(key);
		if (toolIndexOrder.size > INDEX_LIMIT) {
			const oldest = toolIndexOrder.values().next();
			if (!oldest.done) {
				Reflect.deleteProperty(target, oldest.value);
				toolIndexOrder.delete(oldest.value);
			}
		}
		return Reflect.set(target, key, value);
	},
	deleteProperty(target, key) {
		toolIndexOrder.delete(key);
		return Reflect.deleteProperty(target, key);
	}
});
const OVERLAY_META_KEYS = new Set([
	"source",
	"syncStatus",
	"syncLabel",
	"lastSyncedAt",
	"lastError",
	"createdByUserId",
	"created_by_user_id",
	"deletedAt",
	"deleted_at",
	"officialId",
	"officialName",
	"visibility",
	"toolhubResponse",
	"toolhubStatus",
	"toolhubCode",
	"validationErrors",
	"baseRevision",
	"fieldStatuses",
	"reviewStatus",
	"viewerOwned"
]);

/** @param {unknown} value */
function toolText(value) {
	return typeof value === "string" ? value : null;
}

/** @param {unknown} value @returns {value is string | LocalizedUrl} */
function isUrl(value) {
	return (
		typeof value === "string" ||
		(isJsonRecord(value) &&
			typeof value.url === "string" &&
			(value.language === undefined || typeof value.language === "string"))
	);
}

/** @param {unknown} value @returns {value is Tool["sponsor"][number]} */
function isSponsor(value) {
	return (
		typeof value === "string" ||
		(isJsonRecord(value) &&
			(value.name === undefined || typeof value.name === "string") &&
			(value.url === undefined || typeof value.url === "string"))
	);
}

/** @param {unknown} value @returns {value is Tool["replacedBy"]} */
function isReplacement(value) {
	return (
		value === null ||
		typeof value === "string" ||
		(isJsonRecord(value) &&
			(value.name === undefined || typeof value.name === "string") &&
			(value.title === undefined || typeof value.title === "string"))
	);
}

/** @param {unknown} value @returns {value is AuthorObj} */
function isAuthor(value) {
	return (
		isJsonRecord(value) &&
		typeof value.name === "string" &&
		[value.url, value.wikiUsername, value.developerUsername].every(
			(item) => item === null || typeof item === "string"
		)
	);
}

/**
 * Local drafts already use compact field names. Apply only present, correctly
 * typed data fields so metadata and identity never override the canonical tool.
 * @param {Record<string, unknown>} patch
 * @returns {Partial<Tool>}
 */
function dataPatch(patch) {
	/** @type {Partial<Tool>} */
	const data = {};
	for (const [key, value] of Object.entries(patch)) {
		switch (key) {
			case "title":
			case "description":
			case "url":
			case "maintainer":
			case "lifecycle":
				if (typeof value === "string") data[key] = value;
				break;
			case "titleLanguage":
			case "descriptionLanguage":
			case "icon":
			case "wikidata":
			case "subtitle":
			case "subtitleLanguage":
			case "toolType":
			case "license":
			case "repository":
			case "apiUrl":
			case "botUsername":
			case "openhubId":
			case "privacyPolicy":
			case "userDocs":
			case "devDocs":
			case "feedback":
			case "bugtracker":
			case "translate":
			case "created":
			case "modified":
			case "toolinfoUrl":
			case "schema":
			case "recordLanguage":
				if (typeof value === "string" || value === null) data[key] = value;
				break;
			case "deprecated":
			case "experimental":
				if (typeof value === "boolean") data[key] = value;
				break;
			case "authors":
			case "keywords":
			case "technologyUsed":
			case "contentTypes":
			case "subjectDomains":
			case "audiences":
			case "tasks":
			case "forWikis":
			case "uiLanguages":
				if (isJsonArray(value) && value.every((item) => typeof item === "string")) data[key] = value;
				break;
			case "urlAlternates":
			case "userDocsUrls":
			case "devDocsUrls":
			case "feedbackUrls":
			case "privacyPolicyUrls":
			case "bugtrackerUrls":
			case "translateUrls":
				if (isJsonArray(value) && value.every((item) => isUrl(item))) data[key] = value;
				break;
			case "replacedBy":
				if (isReplacement(value)) data.replacedBy = value;
				break;
			case "sponsor":
				if (isJsonArray(value) && value.every((item) => isSponsor(item))) data.sponsor = value;
				break;
			case "authorObjs":
				if (isJsonArray(value) && value.every((item) => isAuthor(item))) data.authorObjs = value;
				break;
		}
	}
	return data;
}

/** @param {Record<string,unknown>} row */
function syncMeta(row) {
	return {
		syncStatus: toolText(row.syncStatus) ?? undefined,
		lastError: toolText(row.lastError) ?? undefined,
		validationErrors: isJsonArray(row.validationErrors) ? row.validationErrors : undefined,
		reviewStatus: toolText(row.reviewStatus) ?? undefined,
		lastSyncedAt: toolText(row.lastSyncedAt) ?? undefined,
		toolhubResponse:
			isJsonRecord(row.toolhubResponse) || row.toolhubResponse === null ? row.toolhubResponse : undefined,
		toolhubStatus: typeof row.toolhubStatus === "number" ? row.toolhubStatus : undefined,
		toolhubCode:
			typeof row.toolhubCode === "number" || typeof row.toolhubCode === "string" ? row.toolhubCode : undefined,
		viewerOwned: typeof row.viewerOwned === "boolean" ? row.viewerOwned : undefined
	};
}

/** @param {Record<string,unknown>} map @param {string} name */
function toolDraftRow(map, name) {
	const row = Object.hasOwn(map, name) ? map[name] : undefined;
	return isJsonRecord(row) ? row : null;
}

/** @param {string} name */
export function isNewTool(name) {
	return Boolean(toolDraftRow(toolNewMap(), name));
}

/** @param {Tool} o */
export function applyToolOverlay(o) {
	return mergeDrafts(o, toolDraftRow(toolEditsMap(), o.name), toolDraftRow(toolAnnosMap(), o.name));
}

/**
 * @param {Tool} o
 * @param {Record<string,unknown> | null} edit
 * @param {Record<string,unknown> | null} annotation
 * @returns {Tool}
 */
function mergeDrafts(o, edit, annotation) {
	if (edit) {
		const e = syncMeta(edit);
		Object.assign(o, dataPatch(edit));
		o.edited = true;
		o.editSyncStatus = e.syncStatus;
		o.editLastError = e.lastError;
		o.editValidationErrors = e.validationErrors;
		o.editReviewStatus = e.reviewStatus;
		o.editLastSyncedAt = e.lastSyncedAt;
		o.editToolhubResponse = e.toolhubResponse;
		o.editToolhubStatus = e.toolhubStatus;
		o.editToolhubCode = e.toolhubCode;
		o.editViewerOwned = e.viewerOwned;
	}
	if (annotation) {
		const a = syncMeta(annotation);
		Object.assign(o, dataPatch(annotation));
		o.annotated = true;
		o.annotationSyncStatus = a.syncStatus;
		o.annotationLastError = a.lastError;
		o.annotationValidationErrors = a.validationErrors;
		o.annotationReviewStatus = a.reviewStatus;
		o.annotationLastSyncedAt = a.lastSyncedAt;
		o.annotationToolhubResponse = a.toolhubResponse;
		o.annotationToolhubStatus = a.toolhubStatus;
		o.annotationToolhubCode = a.toolhubCode;
		o.annotationViewerOwned = a.viewerOwned;
	}
	if (edit || annotation) o.status = statusOf(o); // flags may have changed
	return o;
}

// Build a compact tool object from a locally-registered record (the project
// database that complements the replicated catalog), then overlay edits.
/**
 * @param {string} name
 * @param {Record<string,unknown>} rec
 * @returns {Tool}
 */
function localRecord(name, rec) {
	const o = {
		...baseTool({ name, origin: toolText(rec.origin) || "api" }),
		maintainer: USER.name,
		catalogMetadata: publicCatalogMetadata(rec),
		skillMetadata: skillMetadata(rec),
		evolvedMetadata: isJsonRecord(rec.evolved) ? rec.evolved : null,
		...dataPatch(rec),
		...syncMeta(rec),
		source: toolText(rec.source) ?? undefined,
		syncLabel: toolText(rec.syncLabel) ?? undefined,
		officialName: toolText(rec.officialName) ?? undefined,
		officialId: typeof rec.officialId === "number" ? rec.officialId : undefined,
		visibility: toolText(rec.visibility) ?? undefined
	};
	o.status = statusOf(o);
	INDEX[name] = o;
	return o;
}

/** @param {string} name @param {Record<string,unknown>} rec */
function localToolBase(name, rec) {
	return applyToolOverlay(localRecord(name, rec));
}

// Net-new submission from this browser's overlay cache.
/**
 * @param {string} name
 * @returns {Tool | null}
 */
export function newToolBase(name) {
	const rec = toolDraftRow(toolNewMap(), name);
	return rec ? localToolBase(name, rec) : null;
}

/**
 * Rank what is worth saying about a tool, most consequential first.
 *
 * Deprecated and experimental come first because a maintainer said them about
 * their own tool. Archived is below both because nobody said it: it is this
 * codebase's observation that nothing it can see loads the tool, and a
 * maintainer's own claim about their work outranks our reading of the traffic.
 * @param {{ deprecated: boolean; experimental: boolean; lifecycle?: string }} t
 * @returns {ToolStatus}
 */
export function statusOf(t) {
	return t.deprecated
		? { level: "red", label: "Deprecated" }
		: t.experimental
			? { level: "yellow", label: "Experimental" }
			: t.lifecycle === "archived"
				? { level: "grey", label: "Archived" }
				: { level: "green", label: "Healthy" };
}

/** @param {unknown} v */
export function firstUrl(v) {
	const first = isJsonArray(v) ? v[0] : v;
	return isJsonRecord(first) ? toolText(first.url) : toolText(first) || null;
}

/** Choose the first field with a value.
 * @param {unknown} core @param {unknown} annotation @param {unknown} fallback
 */
export function pick(core, annotation, fallback) {
	return hasValue(core) ? core : hasValue(annotation) ? annotation : fallback;
}

/** @param {unknown} core @param {unknown} annotation */
function listValue(core, annotation) {
	const value = pick(core, annotation, []);
	return isJsonArray(value) ? value : [value];
}
/** @param {unknown} core @param {unknown} annotation */
function strings(core, annotation) {
	return listValue(core, annotation).filter((item) => typeof item === "string");
}
/** @param {unknown} core @param {unknown} annotation */
function urls(core, annotation) {
	return listValue(core, annotation).filter((item) => isUrl(item));
}

const NON_CATALOG_KEYS = new Set([
	"_catalogProjection",
	"_cachedIconUrl",
	"accountRelationships",
	"accountPerson",
	"relationshipPeople",
	"toolinfoDiscovery",
	"toolinfoSource",
	"toolforgeProjects",
	"weeklyViews",
	"status",
	"canonicalRecord",
	...OVERLAY_META_KEYS
]);

/** @param {Record<string,unknown>} record */
function publicCatalogMetadata(record) {
	return Object.fromEntries(Object.entries(record).filter(([key]) => !NON_CATALOG_KEYS.has(key)));
}

/** @param {Record<string,unknown>} record */
function skillMetadata(record) {
	const evolved = record.evolved;
	const value = hasValue(record.skill)
		? record.skill
		: hasValue(record.skills)
			? record.skills
			: isJsonRecord(evolved)
				? evolved.skill
				: null;
	if (isJsonArray(value)) return value.filter(isJsonRecord);
	return isJsonRecord(value) ? value : null;
}

/* Called lazily so a locale catalog installed at boot is picked up. */
function unknownMaintainer() {
	return t("api.unknownMaintainer", "Unknown");
}

/**
 * Raw author records from the upstream API are heterogeneous (string | object | null).
 * @param {unknown} a
 */
function normalizeAuthorObj(a) {
	if (!a) return null;
	if (typeof a === "string") return a ? { name: a, url: null, wikiUsername: null, developerUsername: null } : null;
	if (!isJsonRecord(a)) return null;
	const name = toolText(a.name);
	if (!name) return null;
	return {
		name,
		url: toolText(a.url) || null,
		wikiUsername: toolText(a.wiki_username) || null,
		developerUsername: toolText(a.developer_username) || null
	};
}

/** @param {unknown} value @returns {value is {name:string,evolved:{artifact_id:string}}} */
function isRelatedArtifact(value) {
	return (
		isJsonRecord(value) &&
		typeof value.name === "string" &&
		isJsonRecord(value.evolved) &&
		typeof value.evolved.artifact_id === "string"
	);
}

/** @param {unknown} value @param {unknown} language */
function localizedText(value, language) {
	const field = localizedField(value, language);
	return { value: toolText(field.value), lang: field.lang };
}

/** @param {unknown} row @returns {row is Record<string,unknown>&{name:string}} */
function namedTool(row) {
	return isJsonRecord(row) && typeof row.name === "string" && row.name.length > 0;
}

/** @param {Record<string,unknown>&{name:string}} row */
function toolTitle(row) {
	const field = localizedText(row.title, row._language);
	return { name: row.name, title: field.value || row.name, titleLanguage: field.value ? field.lang : null };
}

/** Keep picker labels consistent with local edits without adding full tools to INDEX.
 * @param {unknown} row
 */
export function toolCandidate(row) {
	if (!namedTool(row)) throw new TypeError("Invalid tool identity");
	const label = toolTitle(row);
	for (const map of [toolEditsMap(), toolAnnosMap()]) {
		const draft = toolDraftRow(map, row.name);
		if (!draft) continue;
		const { title, titleLanguage } = dataPatch(draft);
		if (title !== undefined) label.title = title;
		if (titleLanguage !== undefined) label.titleLanguage = titleLanguage;
	}
	return label;
}

/** @param {Record<string,unknown>&{name:string}} t @returns {Tool} */
function baseTool(t) {
	const ann = isJsonRecord(t.annotations) ? t.annotations : {};
	const descriptionField = localizedText(t.description, t._language);
	const subtitleField = localizedText(pick(t.subtitle, ann.subtitle, null), t._language);
	const authorObjs = (isJsonArray(t.author) ? t.author : [t.author])
		.map((item) => normalizeAuthorObj(item))
		.filter((author) => author !== null);
	const authors = isJsonRecord(t.author) ? [] : authorObjs.map((author) => author.name);
	const creator = isJsonRecord(t.created_by) ? toolText(t.created_by.username) : null;
	const replacement = pick(t.replaced_by, ann.replaced_by, null);
	const deprecated = t.deprecated === true || ann.deprecated === true;
	const experimental = t.experimental === true || ann.experimental === true;
	const userDocsUrls = urls(t.user_docs_url, ann.user_docs_url);
	const devDocsUrls = urls(t.developer_docs_url, ann.developer_docs_url);
	const translateUrls = urls(t.translate_url, ann.translate_url);
	const feedbackUrls = urls(t.feedback_url, ann.feedback_url);
	const bugtrackerUrls = urls(t.bugtracker_url, ann.bugtracker_url);
	const privacyPolicyUrls = urls(t.privacy_policy_url, ann.privacy_policy_url);
	const lifecycle = typeof t._lifecycle === "string" ? t._lifecycle : "";
	return {
		...toolTitle(t),
		description: descriptionField.value || "",
		descriptionLanguage: descriptionField.value ? descriptionField.lang : null,
		url: toolText(pick(t.url, ann.url, "")) ?? "",
		icon: toolText(pick(t.icon, ann.icon, null)),
		keywords: strings(t.keywords, ann.keywords),
		maintainer: authors[0] || creator || unknownMaintainer(),
		authors,
		authorObjs,
		wikidata: toolText(pick(t.wikidata_qid, ann.wikidata_qid, null)),
		subtitle: subtitleField.value || null,
		subtitleLanguage: subtitleField.value ? subtitleField.lang : null,
		sponsor: listValue(t.sponsor, ann.sponsor).filter((item) => isSponsor(item)),
		replacedBy: isReplacement(replacement) ? replacement : null,
		toolType: toolText(pick(t.tool_type, ann.tool_type, null)),
		license: toolText(pick(t.license, ann.license, null)),
		repository: toolText(pick(t.repository, ann.repository, null)),
		apiUrl: firstUrl(pick(t.api_url, ann.api_url, null)),
		urlAlternates: urls(t.url_alternates, ann.url_alternates),
		botUsername: toolText(pick(t.bot_username, ann.bot_username, null)),
		openhubId: toolText(pick(t.openhub_id, ann.openhub_id, null)),
		privacyPolicy: firstUrl(privacyPolicyUrls),
		technologyUsed: strings(t.technology_used, ann.technology_used),
		contentTypes: strings(t.content_types, ann.content_types),
		subjectDomains: strings(t.subject_domains, ann.subject_domains),
		audiences: strings(t.audiences, ann.audiences),
		tasks: strings(t.tasks, ann.tasks),
		forWikis: strings(t.for_wikis, ann.for_wikis),
		uiLanguages: strings(t.available_ui_languages, ann.available_ui_languages),
		userDocsUrls,
		userDocs: firstUrl(userDocsUrls),
		devDocsUrls,
		devDocs: firstUrl(devDocsUrls),
		feedbackUrls,
		feedback: firstUrl(feedbackUrls),
		privacyPolicyUrls,
		bugtrackerUrls,
		bugtracker: firstUrl(bugtrackerUrls),
		translateUrls,
		translate: firstUrl(translateUrls),
		deprecated,
		experimental,
		lifecycle,
		created: toolText(t.created_date) || toolText(t.created) || null,
		modified: toolText(t.modified_date) || toolText(t.modified) || null,
		origin: toolText(t.origin) || "crawler",
		toolinfoUrl: firstUrl(pick(t.toolinfo_url, ann.toolinfo_url, null)),
		schema: toolText(t._schema) || null,
		recordLanguage: toolText(t._language) || null,
		catalogMetadata: publicCatalogMetadata(t),
		skillMetadata: skillMetadata(t),
		relatedArtifacts: isJsonArray(t.related_artifacts)
			? t.related_artifacts.filter((item) => isRelatedArtifact(item))
			: undefined,
		evolvedMetadata: isJsonRecord(t.evolved) ? t.evolved : null,
		catalogProjection: isJsonRecord(t._catalogProjection) ? t._catalogProjection : null,
		cachedIconUrl: toolText(t._cachedIconUrl) || null,
		accountRelationships: readRelationships(t.accountRelationships),
		accountPerson: isAccountPerson(t.accountPerson) ? { ...t.accountPerson } : undefined,
		relationshipPeople: readRelationshipPeople(t.relationshipPeople),
		weeklyViews: 0,
		status: statusOf({ deprecated, experimental, lifecycle })
	};
}

/** @param {unknown} row @returns {Tool} */
export function readBase(row) {
	if (!namedTool(row)) throw new TypeError("Invalid tool identity");
	return baseTool(row);
}

/** @param {Tool} tool */
function indexTool(tool) {
	INDEX[tool.name] = tool;
	return tool;
}

/** @param {unknown} row @returns {Tool} */
export function readTool(row) {
	return applyToolOverlay(readBase(row));
}

/** @param {unknown} row @returns {Tool} */
export function normalizeTool(row) {
	return indexTool(readTool(row));
}

/**
 * Create after the last await and discard at the end of one synchronous
 * pass. Empty pages read nothing. Copy only matching drafts so nested data
 * stays independent when one tool occurs in multiple lists.
 */
export function toolBatch() {
	/** @type {Record<string,unknown> | undefined} */
	let draftEdits;
	/** @type {Record<string,unknown> | undefined} */
	let draftAnnotations;
	/** @param {Tool} tool */
	function overlay(tool) {
		draftEdits ??= toolEditsMap();
		draftAnnotations ??= toolAnnosMap();
		const edit = toolDraftRow(draftEdits, tool.name);
		const annotation = toolDraftRow(draftAnnotations, tool.name);
		return mergeDrafts(tool, edit && structuredClone(edit), annotation && structuredClone(annotation));
	}
	/** @param {unknown} row */
	const read = (row) => overlay(readBase(row));
	/** @param {unknown} row */
	const normalize = (row) => indexTool(read(row));
	/** @param {string} name @param {Record<string,unknown>} rec */
	const local = (name, rec) => overlay(localRecord(name, rec));
	return {
		normalizeTool: normalize,
		readTool: read,
		/** @param {Record<string,unknown>} list */
		normalizeList: (list) => buildList(list, normalize),
		localToolBase: local,
		newTools() {
			const tools = [];
			for (const [name, rec] of Object.entries(toolNewMap())) {
				if (isJsonRecord(rec)) tools.push(local(name, rec));
			}
			return tools;
		}
	};
}

/** @param {Record<string,unknown>} list @param {number} toolCount */
function listMetadata(list, toolCount) {
	return {
		id: typeof list.id === "number" ? list.id : (toolText(list.id) ?? ""),
		title: toolText(list.title) || t("api.untitledList", "Untitled list"),
		description: toolText(list.description) || "",
		toolCount
	};
}

/** @param {Record<string,unknown>} list */
export function listOverview(list) {
	return listMetadata(list, isJsonArray(list.tools) ? list.tools.filter((tool) => namedTool(tool)).length : 0);
}

/** @param {Record<string,unknown>} list @returns {ToolList} */
export function normalizeList(list) {
	return toolBatch().normalizeList(list);
}

/** @param {Record<string,unknown>} list @param {(row:unknown) => Tool} normalize @returns {ToolList} */
function buildList(list, normalize) {
	const tools = isJsonArray(list.tools)
		? list.tools.filter((tool) => namedTool(tool)).map((tool) => normalize(tool))
		: [];
	return { ...listMetadata(list, tools.length), tools, featured: Boolean(list.featured) };
}

/**
 * @param {string} fallbackId
 * @param {unknown} raw
 * @returns {{ id: string, title: string, description: string, tools: string[] } | null}
 */
export function officialListSource(fallbackId, raw) {
	if (!isJsonRecord(raw)) return null;
	return {
		id: typeof raw.id === "string" || Number.isSafeInteger(raw.id) ? String(raw.id) : fallbackId,
		title: typeof raw.title === "string" ? raw.title : "",
		description: typeof raw.description === "string" ? raw.description : "",
		tools: (isJsonArray(raw.tools) ? raw.tools : [])
			.map((tool) =>
				typeof tool === "string" ? tool : isJsonRecord(tool) && typeof tool.name === "string" ? tool.name : ""
			)
			.filter(Boolean)
	};
}

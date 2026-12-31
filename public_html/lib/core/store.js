// SPDX-License-Identifier: GPL-3.0-or-later
import { onCacheReset, resetCaches } from "./cache-lifetime.js";
import { API_STORAGE_TOTAL_MAX_CHARS } from "./api-cache-policy.js";
import { reportFailure } from "./failures.js";
import { SYNC_STATUS, syncStatusLabel } from "./sync-labels.js";
export { SYNC_STATUS } from "./sync-labels.js";
import { isJsonArray, isJsonRecord, parseJson } from "./json.js";
import { serverSession, serverUserName, sessionOwnsOverlay, signedIn, USER } from "./session.js";
import { changedOverlay, DEMO_KEYS, mergeOverlay, overlayPrefix, readOverlayRecord } from "./overlay-changes.js";
import { readRelationships } from "./tool-records.js";

export { DEMO_KEYS } from "./overlay-changes.js";
export const FEED_LOG_CAP = 100;
const PUBLIC_API_CACHE_KEY = "toolhub-api-cache:v1";
const PUBLIC_REVISION = "toolhub-api-revision:v1";
export function publicCacheRevision() {
	try {
		return localStorage.getItem(PUBLIC_REVISION) || "";
	} catch {
		return "";
	}
}
export function advancePublicRevision() {
	try {
		const revision = crypto.randomUUID();
		localStorage.setItem(PUBLIC_REVISION, revision);
		return revision;
	} catch {
		reportFailure("cache-revision");
		publicApiCacheClear();
		return "";
	}
}
onCacheReset((kind) => {
	if (kind === "all" || kind === "session") {
		advancePublicRevision();
		publicApiCacheClear();
	}
});
export const SOURCE = {
	official: "official",
	local: "local"
};
/* ===== Evolved overlay store — localStorage cache, namespaced. Holds the
   user-created delta (favorites, lists, drafts, annotations) layered onto live
   data. With a real session these keys sync to Evolved's backend; supported
   flows publish through the backend's /v1/write/* official-first lifecycle. */

/**
 * @param {number} maxAgeMs
 * @returns {[string, { data: unknown, ts: number }][]}
 */
export function publicApiCacheLoad(maxAgeMs) {
	try {
		const raw = localStorage.getItem(PUBLIC_API_CACHE_KEY);
		const parsed = raw && raw.length <= API_STORAGE_TOTAL_MAX_CHARS ? parseJson(raw) : null;
		if (
			!isJsonRecord(parsed) ||
			!isJsonArray(parsed.entries) ||
			(parsed.schemaVersion !== undefined && parsed.schemaVersion !== 1) ||
			(parsed.revision !== undefined && parsed.revision !== publicCacheRevision())
		) {
			return [];
		}
		const now = Date.now();
		/** @type {[string, { data: unknown, ts: number }][]} */
		const out = [];
		for (const item of parsed.entries) {
			if (!isJsonArray(item)) continue;
			const [url, entry] = item;
			if (typeof url !== "string" || !isJsonRecord(entry) || !Object.hasOwn(entry, "data")) continue;
			if (!validTimestamp(entry.ts, now, maxAgeMs)) continue;
			out.push([url, { data: entry.data, ts: entry.ts }]);
		}
		return out;
	} catch {
		return [];
	}
}
/**
 * Persist the public API cache from an already-serialized payload.
 *
 * The caller serializes, because it has to measure each entry against a storage
 * budget anyway; taking the finished string here means the cache is stringified
 * once per entry instead of once for sizing and again for writing.
 *
 * @param {string} payload a JSON string of `{ entries: [url, { data, ts }][] }`
 * @returns {boolean} false when storage rejected the write (quota, disabled)
 */
export function publicApiCacheSave(payload) {
	try {
		localStorage.setItem(PUBLIC_API_CACHE_KEY, payload);
		return true;
	} catch {
		return false;
	}
}
export function publicApiCacheClear() {
	try {
		localStorage.removeItem(PUBLIC_API_CACHE_KEY);
	} catch {
		reportFailure("cache-clear");
	}
}
/* Health summaries survive the page so a card can show its score in the very
   first paint. Without this the in-memory map starts empty on every load, every
   name reads as stale, and the score can only arrive in a later repaint. */
export const TOOL_SUMMARY_CACHE_KEY = "toolhub-tool-summaries:v1";
/* How long a stored summary is worth showing at all. Longer than the
   revalidation TTL in signals.js on purpose: that one decides when to refresh
   in the background, this one decides when a score is too old to display. */
export const TOOL_SUMMARY_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
/* A summary runs about 8KB (the maintainer block and health.sourceHealth are
   most of it), so the character budget binds long before this count does. It is
   only a ceiling against pathologically small summaries. */
const TOOL_SUMMARY_CACHE_MAX = 250;
/* Roughly 48 tools — a full landing page plus recently opened tools — while
   leaving room for the much larger API response cache in the same origin. */
const TOOL_SUMMARY_CACHE_MAX_CHARS = 400000;
/** @param {unknown} ts @param {number} now @param {number} lifetime @returns {ts is number} */
function validTimestamp(ts, now, lifetime) {
	return typeof ts === "number" && Number.isFinite(ts) && ts <= now && now - ts <= lifetime;
}

/** @typedef {{ summary: Record<string, unknown>, ts: number, view?: string }} StoredToolSummary */
/** @returns {Record<string, StoredToolSummary>} */
export function toolSummaryCacheRead() {
	try {
		const now = Date.now();
		const text = localStorage.getItem(TOOL_SUMMARY_CACHE_KEY) || "{}";
		if (text.length > TOOL_SUMMARY_CACHE_MAX_CHARS) return {};
		const raw = parseJson(text);
		if (!isJsonRecord(raw)) return {};
		const valid = Object.entries(raw)
			.filter(
				/** @returns {pair is [string, StoredToolSummary]} */ (pair) => {
					const entry = pair[1];
					return (
						isJsonRecord(entry) &&
						isJsonRecord(entry.summary) &&
						(entry.view === undefined || typeof entry.view === "string") &&
						validTimestamp(entry.ts, now, TOOL_SUMMARY_CACHE_TTL_MS)
					);
				}
			)
			.sort(([, a], [, b]) => b.ts - a.ts)
			.slice(0, TOOL_SUMMARY_CACHE_MAX);
		return Object.fromEntries(valid);
	} catch {
		return {};
	}
}
/** @param {Record<string, StoredToolSummary>} cache */
export function toolSummaryCacheWrite(cache) {
	try {
		const newest = Object.entries(cache)
			.sort((a, b) => b[1].ts - a[1].ts)
			.slice(0, TOOL_SUMMARY_CACHE_MAX);
		// Keep the most recently seen summaries that fit in the budget. Measured
		// per entry rather than by halving the list, which would discard entries
		// that still had room, and rather than letting a quota error throw the
		// whole cache away.
		/** @type {Record<string, StoredToolSummary>} */
		const kept = {};
		let used = 2; // the enclosing braces
		for (const [name, entry] of newest) {
			const cost = JSON.stringify(entry).length + name.length + 4; // "name":…,
			if (used + cost > TOOL_SUMMARY_CACHE_MAX_CHARS) break;
			used += cost;
			kept[name] = entry;
		}
		localStorage.setItem(TOOL_SUMMARY_CACHE_KEY, JSON.stringify(kept));
	} catch {
		reportFailure("summary-cache-write");
	}
}
const RECENT_OWNER_CACHE_KEY = "toolhub-recent-owner-by-tool:v1";
const RECENT_OWNER_CACHE_TTL_MS = 15 * 60 * 1000;
const RECENT_OWNER_CACHE_MAX = 120;
const OWNER_CHAR_LIMIT = 96000;
onCacheReset((kind) => {
	if (kind === "session" || kind === "all") localStorage.removeItem(RECENT_OWNER_CACHE_KEY);
});
/** @returns {Record<string, { owner: string, ts: number }>} */
function recentOwnerCacheRead() {
	try {
		const now = Date.now();
		const text = localStorage.getItem(RECENT_OWNER_CACHE_KEY) || "{}";
		if (text.length > OWNER_CHAR_LIMIT) return {};
		const raw = parseJson(text);
		if (!isJsonRecord(raw)) return {};
		const valid = Object.entries(raw)
			.filter(
				/** @returns {pair is [string, { owner:string, ts:number }]} */ (pair) => {
					const entry = pair[1];
					return (
						isJsonRecord(entry) &&
						typeof entry.owner === "string" &&
						validTimestamp(entry.ts, now, RECENT_OWNER_CACHE_TTL_MS)
					);
				}
			)
			.sort(([, a], [, b]) => b.ts - a.ts)
			.slice(0, RECENT_OWNER_CACHE_MAX);
		return Object.fromEntries(valid);
	} catch {
		return {};
	}
}
/** @param {Record<string, { owner: string, ts: number }>} cache */
function recentOwnerCacheWrite(cache) {
	try {
		const bounded = Object.fromEntries(
			Object.entries(cache)
				.sort((a, b) => b[1].ts - a[1].ts)
				.slice(0, RECENT_OWNER_CACHE_MAX)
		);
		const serialized = JSON.stringify(bounded);
		if (serialized.length <= OWNER_CHAR_LIMIT) localStorage.setItem(RECENT_OWNER_CACHE_KEY, serialized);
		else localStorage.removeItem(RECENT_OWNER_CACHE_KEY);
	} catch {
		reportFailure("owner-cache-write");
	}
}
/** @param {string} name */
export function recentOwnerCacheGet(name) {
	const cache = recentOwnerCacheRead();
	return Object.hasOwn(cache, name) ? cache[name]?.owner : undefined;
}
/** @param {string} name @param {string} owner */
export function recentOwnerCacheSet(name, owner) {
	const cache = recentOwnerCacheRead();
	cache[name] = { owner, ts: Date.now() };
	recentOwnerCacheWrite(cache);
}
/** @param {string} name */
export function recentOwnerCacheDelete(name) {
	const cache = recentOwnerCacheRead();
	if (!Object.hasOwn(cache, name)) return;
	delete cache[name];
	recentOwnerCacheWrite(cache);
}

// /v1/me/tools/ is private. Keep only the active view's compact base
// cards in memory for repaints. v2 also included discarded local edits.
const PERSONAL_TOOLS_MAX_AGE_MS = 5 * 60 * 1000;
const PERSONAL_TOOLS_MAX_CHARS = 300000;
const PERSONAL_TOOLS_LIMIT = 200;
/** @typedef {{tools: Record<string, unknown>[], updatedAt: number}} PersonalToolsEntry */
/** @type {{session: ReturnType<typeof serverSession>, entry: PersonalToolsEntry} | undefined} */
let personalCardEntry;
function clearPersonalCards() {
	personalCardEntry = undefined;
	try {
		localStorage.removeItem("toolhub-personal-tools:v2");
	} catch {
		reportFailure("cache-clear");
	}
}
clearPersonalCards();
onCacheReset(clearPersonalCards);

/** @param {string} username */
export function personalToolsCacheGet(username) {
	const session = serverSession();
	if (
		!personalCardEntry ||
		personalCardEntry.session !== session ||
		session.phase !== "signed-in" ||
		session.identity.username !== username
	) {
		return null;
	}
	if (!validTimestamp(personalCardEntry.entry.updatedAt, Date.now(), PERSONAL_TOOLS_MAX_AGE_MS)) {
		personalCardEntry = undefined;
		return null;
	}
	return structuredClone(personalCardEntry.entry);
}

/** @param {unknown} rows */
function personalCardRelationships(rows) {
	if (!isJsonArray(rows)) return undefined;
	return readRelationships(rows).map(
		({ type, requestedRelationship, status, isVerified, observedNames, evidence }) => ({
			type,
			requestedRelationship,
			status,
			isVerified,
			observedNames: [
				...(observedNames || []),
				...(evidence || []).map((item) => item.observedName).filter(Boolean)
			]
		})
	);
}

/** @param {AccountPerson} person */
function personalCardIdentity({ id, slug, displayName }) {
	return { id, slug, displayName };
}

/**
 * Home cards are read through batch.readTool, so keep its input spelling.
 * Cards and quick views need labels, matching fields and completeness signals.
 * Leave diagnostics, full catalog copies and evidence in their own stores.
 * @param {Pick<Tool, "name"> & Partial<Tool>} tool
 */
function personalToolCard(tool) {
	return {
		name: tool.name,
		title: tool.titleLanguage ? { [tool.titleLanguage]: tool.title } : tool.title,
		description: tool.descriptionLanguage ? { [tool.descriptionLanguage]: tool.description } : tool.description,
		url: tool.url,
		icon: tool.icon,
		_cachedIconUrl: tool.cachedIconUrl,
		keywords: tool.keywords,
		author: tool.authorObjs?.map(({ name, wikiUsername, developerUsername }) => ({
			name,
			wiki_username: wikiUsername,
			developer_username: developerUsername
		})),
		created_by: tool.maintainer ? { username: tool.maintainer } : undefined,
		tool_type: tool.toolType,
		license: tool.license,
		repository: tool.repository,
		audiences: tool.audiences,
		tasks: tool.tasks,
		for_wikis: tool.forWikis,
		available_ui_languages: tool.uiLanguages,
		user_docs_url: tool.userDocs,
		developer_docs_url: tool.devDocs,
		feedback_url: tool.feedback,
		bugtracker_url: tool.bugtracker,
		deprecated: tool.deprecated,
		experimental: tool.experimental,
		_lifecycle: tool.lifecycle,
		modified: tool.modified,
		accountPerson: tool.accountPerson && personalCardIdentity(tool.accountPerson),
		accountRelationships: personalCardRelationships(tool.accountRelationships),
		relationshipPeople: tool.relationshipPeople?.map((person) => ({
			...personalCardIdentity(person),
			identifiers: person.identifiers?.map(({ value }) => ({ value })),
			relationships: personalCardRelationships(person.relationships)
		}))
	};
}

/** @param {string} username @param {Tool[]} tools */
export function personalToolsCacheSet(username, tools) {
	const session = serverSession();
	if (session.phase !== "signed-in" || !username || session.identity.username !== username) return;
	personalCardEntry = undefined;
	if (tools.some((tool) => tool.edited || tool.annotated)) return;
	const entry = {
		tools: tools.slice(0, PERSONAL_TOOLS_LIMIT).map((tool) => personalToolCard(tool)),
		updatedAt: Date.now()
	};
	if (JSON.stringify(entry).length <= PERSONAL_TOOLS_MAX_CHARS) {
		personalCardEntry = { session, entry: structuredClone(entry) };
	}
}
/** @param {string} storageKey */
function readOverlay(storageKey) {
	return readOverlayRecord(localStorage.getItem(storageKey));
}

/**
 * Called only by the still-current hydration request, before publication.
 * @param {import("./session.js").ServerIdentity} identity
 * @param {string} key @param {unknown} remote
 */
export function hydrateOverlay(identity, key, remote) {
	const state = serverSession();
	if (state.phase !== "hydrating" || state.identity !== identity || !sessionOwnsOverlay()) return false;
	try {
		const storageKey = overlayPrefix(identity.username) + key;
		const merged = mergeOverlay(key, readOverlay(storageKey), remote);
		localStorage.setItem(storageKey, JSON.stringify(merged));
		return true;
	} catch {
		return false;
	}
}

/** @param {import("./session.js").ServerIdentity} identity @param {string} key */
function currentOverlay(identity, key) {
	const state = serverSession();
	if (state.phase !== "signed-in" || state.identity !== identity || !sessionOwnsOverlay()) return null;
	return readOverlay(overlayPrefix(identity.username) + key);
}

/** @param {import("./session.js").ServerIdentity} identity
 * @param {string} key @param {string} batch
 */
export function overlayBatchActive(identity, key, batch) {
	return currentOverlay(identity, key)?.pending?.batch === batch;
}

/** @param {import("./session.js").ServerIdentity} identity
 * @param {string} key @param {string} version
 */
export function acknowledgeOverlay(identity, key, version) {
	const saved = currentOverlay(identity, key);
	if (saved?.pending?.version === version) {
		localStorage.setItem(overlayPrefix(identity.username) + key, JSON.stringify({ value: saved.value }));
	}
}

/** @typedef {(key:string,value:unknown,submission:import("./overlay-changes.js").Submission)=>void} StoreSync */
/** @type {StoreSync | null} */
let storeSync = null;
let syncMuted = false;
/** @param {StoreSync | null} fn */
export function setStoreSync(fn) {
	storeSync = typeof fn === "function" ? fn : null;
}
/**
 * @template T
 * @param {() => T} run
 * @returns {T}
 */
export function withSyncMuted(run) {
	const prior = syncMuted;
	syncMuted = true;
	try {
		return run();
	} finally {
		syncMuted = prior;
	}
}
/** @type {Map<string, unknown> | null} */
let preview = null;
/**
 * @typedef {{ source?: string, syncStatus?: string, syncLabel?: string, lastSyncedAt?: string, lastError?: string, createdByUserId?: number, viewerOwned?: boolean, deletedAt?: string, officialId?: number, officialName?: string, visibility?: string, toolhubResponse?: Record<string, unknown> | null, toolhubStatus?: number, toolhubCode?: number | string, validationErrors?: unknown[], baseRevision?: string, fieldStatuses?: Record<string, string>, reviewStatus?: string }} SyncMeta
 * @typedef {{ id: string, title: string, description: string, tools: string[], modified?: string, created?: string } & SyncMeta} DemoList
 */
export const demoStore = {
	/**
	 * @param {string} k
	 * @param {unknown} [def]
	 * @returns {unknown}
	 */
	get(k, def) {
		try {
			if (preview?.has(k)) return structuredClone(preview.get(k));
			const username = serverUserName();
			if (!username || !sessionOwnsOverlay()) return def;
			const record = readOverlay(overlayPrefix(username) + k);
			if (!record) return def;
			const { value } = record;
			switch (k) {
				case DEMO_KEYS.toolNew:
				case DEMO_KEYS.toolAnnos:
				case DEMO_KEYS.toolEdits:
					return isJsonRecord(value) ? value : def;
				case DEMO_KEYS.favorites:
				case DEMO_KEYS.lists:
				case DEMO_KEYS.crawlerUrls:
				case DEMO_KEYS.revisions:
				case DEMO_KEYS.auditlogs:
					return isJsonArray(value) ? value : def;
				default:
					return value;
			}
		} catch {
			return def;
		}
	},
	/**
	 * @param {string} k
	 * @param {unknown} v
	 */
	set(k, v) {
		if (preview) {
			preview.set(k, v);
			return true;
		}
		const username = serverUserName();
		if (!username || !sessionOwnsOverlay()) return false;
		let submission;
		try {
			const storageKey = overlayPrefix(username) + k;
			const record = changedOverlay(k, readOverlay(storageKey), v);
			localStorage.setItem(storageKey, JSON.stringify(record));
			submission = record.pending;
		} catch {
			reportFailure("local-storage-write", !syncMuted && k !== DEMO_KEYS.auditlogs && k !== DEMO_KEYS.revisions);
			return false;
		}
		if (storeSync && !syncMuted) storeSync(k, v, submission);
		return true;
	},
	/** @param {string} k */
	remove(k) {
		const username = serverUserName();
		if (!username || !sessionOwnsOverlay()) return false;
		// Collection deletions must retain the IDs removed until confirmed.
		if (Object.values(DEMO_KEYS).includes(k)) {
			const map = k === DEMO_KEYS.toolNew || k === DEMO_KEYS.toolAnnos || k === DEMO_KEYS.toolEdits;
			return demoStore.set(k, map ? {} : []);
		}
		try {
			localStorage.removeItem(overlayPrefix(username) + k);
			return true;
		} catch {
			return false;
		}
	},
	clearAll() {
		const username = serverUserName();
		if (!username || !sessionOwnsOverlay()) return;
		const prefix = overlayPrefix(username);
		Object.keys(localStorage)
			.filter((k) => k.startsWith(prefix))
			.forEach((k) => localStorage.removeItem(k));
		resetCaches("session");
	}
};

/** Styleguide previews are scoped to one synchronous render, including when
 * signed out. Never persist fixtures or rewrite dirty versions on restore.
 * @template T
 * @param {Record<string, unknown>} fixture
 * @param {() => T} render
 * @returns {T}
 */
export function withDemoFixture(fixture, render) {
	const prior = preview;
	preview = new Map([...(prior || []), ...Object.entries(fixture)]);
	try {
		return withSyncMuted(render);
	} finally {
		preview = prior;
	}
}
/**
 * @template {object} T
 * @param {T & SyncMeta & {id?: unknown}} out
 * @param {Partial<SyncMeta>} [meta]
 * @returns {T}
 */
export function stampSyncMeta(out, meta = {}) {
	const idCandidate = meta.officialId ?? out.officialId ?? (typeof out.id === "number" ? out.id : undefined);
	const officialId = typeof idCandidate === "number" && Number.isFinite(idCandidate) ? idCandidate : undefined;
	if (meta.source) out.source = meta.source;
	if (!out.source) out.source = officialId ? SOURCE.official : SOURCE.local;
	if (meta.syncStatus) out.syncStatus = meta.syncStatus;
	if (!out.syncStatus) out.syncStatus = officialId ? SYNC_STATUS.official : SYNC_STATUS.localDraft;
	if (meta.lastError !== undefined) out.lastError = meta.lastError;
	if (meta.lastSyncedAt !== undefined) out.lastSyncedAt = meta.lastSyncedAt;
	if (meta.createdByUserId !== undefined) out.createdByUserId = meta.createdByUserId;
	if (meta.viewerOwned !== undefined) out.viewerOwned = meta.viewerOwned;
	if (meta.deletedAt !== undefined) out.deletedAt = meta.deletedAt;
	if (meta.officialId !== undefined) out.officialId = meta.officialId;
	if (meta.officialName !== undefined) out.officialName = meta.officialName;
	if (meta.visibility !== undefined) out.visibility = meta.visibility;
	if (meta.toolhubResponse !== undefined) out.toolhubResponse = meta.toolhubResponse;
	if (meta.toolhubStatus !== undefined) out.toolhubStatus = meta.toolhubStatus;
	if (meta.toolhubCode !== undefined) out.toolhubCode = meta.toolhubCode;
	if (meta.validationErrors !== undefined) out.validationErrors = meta.validationErrors;
	if (meta.baseRevision !== undefined) out.baseRevision = meta.baseRevision;
	if (meta.fieldStatuses !== undefined) out.fieldStatuses = meta.fieldStatuses;
	if (meta.reviewStatus !== undefined) out.reviewStatus = meta.reviewStatus;
	if (out.syncStatus === SYNC_STATUS.official && !out.lastSyncedAt) out.lastSyncedAt = new Date().toISOString();
	out.syncLabel = syncStatusLabel(out.syncStatus);
	return out;
}
// Favorites overlay. Signed-in UI attempts POST/DELETE /api/user/favorites/
// through the backend bridge; this local set keeps the UI responsive.
/** @param {string} key */
function storedArray(key) {
	const value = demoStore.get(key);
	return isJsonArray(value) ? value : [];
}

/** @param {string} key */
function storedRows(key) {
	return storedArray(key).filter(isJsonRecord);
}

/** @returns {string[]} */
export function favNames() {
	return storedArray(DEMO_KEYS.favorites).filter((value) => typeof value === "string");
}
/** @param {string} name */
export function isFav(name) {
	return favNames().includes(name);
}
/** @param {string} name */
export function toggleFav(name) {
	const f = favNames(),
		i = f.indexOf(name);
	const willFavorite = i === -1;
	if (willFavorite) f.push(name);
	else f.splice(i, 1);
	// A failed local write does not authorize either official mutation.
	return demoStore.set(DEMO_KEYS.favorites, f) ? willFavorite : null;
}
// List overlay. Official list writes go through Toolhub where possible; local
// draft lists store real tool names while the tool data itself stays live.
/**
 * Older local lists may have numeric IDs and omit tools or description.
 * @typedef {{id:string|number,title?:string,description?:string,tools?:string[],modified?:string,created?:string} & SyncMeta} StoredList
 * @typedef {{url:string,added?:string,id?:number,localId?:number} & SyncMeta} CrawlerUrl
 */

/** @param {Record<string, unknown>} row */
function validStoredMeta(row) {
	return (
		[
			"source",
			"syncStatus",
			"syncLabel",
			"lastSyncedAt",
			"lastError",
			"deletedAt",
			"officialName",
			"visibility",
			"baseRevision",
			"reviewStatus"
		].every((key) => row[key] === undefined || typeof row[key] === "string") &&
		["createdByUserId", "officialId", "toolhubStatus"].every(
			(key) => row[key] === undefined || Number.isFinite(row[key])
		) &&
		(row.viewerOwned === undefined || typeof row.viewerOwned === "boolean") &&
		(row.toolhubResponse === undefined || row.toolhubResponse === null || isJsonRecord(row.toolhubResponse)) &&
		(row.toolhubCode === undefined || typeof row.toolhubCode === "string" || Number.isFinite(row.toolhubCode)) &&
		(row.validationErrors === undefined || isJsonArray(row.validationErrors)) &&
		(row.fieldStatuses === undefined ||
			(isJsonRecord(row.fieldStatuses) &&
				Object.values(row.fieldStatuses).every((item) => typeof item === "string")))
	);
}

/** @param {unknown} row @returns {row is StoredList} */
export function isStoredList(row) {
	return (
		isJsonRecord(row) &&
		(typeof row.id === "string" || Number.isFinite(row.id)) &&
		(row.title === undefined || typeof row.title === "string") &&
		["description", "modified", "created"].every((key) => row[key] === undefined || typeof row[key] === "string") &&
		(row.tools === undefined || (isJsonArray(row.tools) && row.tools.every((item) => typeof item === "string"))) &&
		validStoredMeta(row)
	);
}

export function demoLists() {
	return storedArray(DEMO_KEYS.lists).filter((row) => isStoredList(row));
}
/**
 * @param {string} id
 * @returns {StoredList | null}
 */
export function demoListGet(id) {
	return demoLists().find((l) => String(l.id) === String(id)) || null;
}
/** @param {string} id */
export function isDemoListId(id) {
	return String(id).startsWith("demo-");
}
/** @returns {DemoList} */
export function demoListNew() {
	return stampSyncMeta({
		id: `demo-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4).toString(36)}`,
		title: "",
		description: "",
		tools: []
	});
}
/**
 * @param {StoredList} list
 * @param {Partial<SyncMeta>} [meta]
 */
export function demoListSave(list, meta = {}) {
	const all = demoLists(),
		i = all.findIndex((l) => l.id === list.id);
	list.modified = new Date().toISOString();
	stampSyncMeta(list, meta);
	if (i === -1) {
		list.created = list.modified;
		all.unshift(list);
	} else {
		all[i] = list;
	}
	return demoStore.set(DEMO_KEYS.lists, all) ? list : null;
}
/** @param {string} id */
export function demoListDelete(id) {
	return demoStore.set(
		DEMO_KEYS.lists,
		demoLists().filter((l) => String(l.id) !== String(id))
	);
}
// Toggle a tool's membership in a local Evolved list; returns true if now present.
/**
 * @param {string} id
 * @param {string} name
 */
export function listToolToggle(id, name) {
	const l = demoListGet(id);
	if (!l) return false;
	l.tools ??= [];
	const i = l.tools.indexOf(name);
	if (i === -1) l.tools.push(name);
	else l.tools.splice(i, 1);
	return demoListSave(l) ? i === -1 : null;
}
/* ===== Tool overlays — edits / annotations / new submissions ===============
   Official writes are attempted through /v1/write/* when signed in. These
   COMPACT-shaped records remain the local Evolved draft/fallback layer merged
   onto replicated Toolhub data by applyToolOverlay(). */
/**
 * @param {string} key
 * @returns {Record<string, unknown>}
 */
export function storeMap(key) {
	const value = demoStore.get(key);
	return isJsonRecord(value) ? value : {};
}
/**
 * @param {string} key
 * @template T
 * @param {T[]} [live]
 * @returns {Array<Record<string,unknown> | T>}
 */
export function demoFeed(key, live) {
	return [...(signedIn() ? storedRows(key) : []), ...(live || [])];
}
export const toolEditsMap = () => storeMap(DEMO_KEYS.toolEdits);
export const toolAnnosMap = () => storeMap(DEMO_KEYS.toolAnnos);
export const toolNewMap = () => storeMap(DEMO_KEYS.toolNew);
/** @param {string} name */
export function clearLocalToolDraft(name) {
	const edits = toolEditsMap();
	delete edits[name];
	demoStore.set(DEMO_KEYS.toolEdits, edits);
	const created = toolNewMap();
	delete created[name];
	demoStore.set(DEMO_KEYS.toolNew, created);
}
// Append local revision + audit-log rows so feeds/history reflect Evolved edits.
/**
 * @param {string} action
 * @param {string} name
 * @param {string} title
 */
export function logActivity(action, name, title) {
	const ts = new Date().toISOString(),
		id = `d${Date.now()}${Math.floor(Math.random() * 1e3)}`;
	const rev = storedRows(DEMO_KEYS.revisions);
	rev.unshift({
		id,
		timestamp: ts,
		user: { username: USER.name },
		comment: `Evolved: ${action}`,
		content_type: "tool",
		content_id: name,
		content_title: title,
		_evolved: true
	});
	demoStore.set(DEMO_KEYS.revisions, rev.slice(0, FEED_LOG_CAP));
	const aud = storedRows(DEMO_KEYS.auditlogs);
	aud.unshift({
		id,
		timestamp: ts,
		user: { username: USER.name },
		action,
		target: { type: "tool", id: name, label: title },
		_evolved: true
	});
	demoStore.set(DEMO_KEYS.auditlogs, aud.slice(0, FEED_LOG_CAP));
}
/** @param {string} name */
export function demoRevisionsFor(name) {
	// Stryker disable next-line ArrayDeclaration — the live arg is immediately filtered by `content_id === name`; any injected element lacks content_id and is dropped, so a non-empty default produces identical output: equivalent.
	return demoFeed(DEMO_KEYS.revisions, []).filter((r) => r.content_id === name);
}
// Evolved crawler registration cache. Official URL writes go to Toolhub first;
// local URLs and pasted Toolinfo are stored in Evolved.
/** @param {unknown} row @returns {row is CrawlerUrl} */
export function isCrawlerUrl(row) {
	return (
		isJsonRecord(row) &&
		typeof row.url === "string" &&
		(row.added === undefined || typeof row.added === "string") &&
		["id", "localId"].every((key) => row[key] === undefined || Number.isFinite(row[key])) &&
		validStoredMeta(row)
	);
}

export function crawlerUrls() {
	return storedArray(DEMO_KEYS.crawlerUrls).filter((row) => isCrawlerUrl(row));
}
/**
 * @param {string} url
 * @param {number | undefined} [id]
 * @param {(Partial<SyncMeta> & { localId?: number })} [meta]
 */
export function crawlerUrlAdd(url, id, meta = {}) {
	const a = crawlerUrls();
	const existing = a.find((x) => x.url === url);
	const localId = typeof meta.localId === "number" && Number.isFinite(meta.localId) ? meta.localId : undefined;
	const nextMeta =
		id === undefined
			? meta
			: { source: SOURCE.official, syncStatus: SYNC_STATUS.official, officialId: id, ...meta };
	if (existing) {
		if (id !== undefined) {
			existing.id = id;
			existing.officialId = id;
		}
		if (localId !== undefined) existing.localId = localId;
		stampSyncMeta(existing, nextMeta);
	} else {
		/** @type {{ url: string, added: string, id?: number, officialId?: number, localId?: number }} */
		const row = { url, added: new Date().toISOString() };
		if (id !== undefined) {
			row.id = id;
			row.officialId = id;
		}
		if (localId !== undefined) row.localId = localId;
		stampSyncMeta(row, nextMeta);
		a.unshift(row);
	}
	return demoStore.set(DEMO_KEYS.crawlerUrls, a);
}
/** @param {string} url */
export function crawlerUrlDelete(url) {
	return demoStore.set(
		DEMO_KEYS.crawlerUrls,
		crawlerUrls().filter((x) => x.url !== url)
	);
}
// Ingest one toolinfo object or an array, upserting Evolved records (origin=crawler).
/** @param {string} text */
export function ingestToolinfo(text) {
	let data;
	try {
		data = parseJson(text);
	} catch (e) {
		return { error: `Invalid JSON: ${e instanceof Error ? e.message : String(e)}` };
	}
	const items = isJsonArray(data) ? data : [data];
	/** @type {Record<string, unknown>} */
	const m = { __proto__: null, ...toolNewMap() };
	let added = 0,
		updated = 0;
	/** @type {string[]} */
	const errors = [];
	/** @type {Array<{action:string, name:string, title:string}>} */
	const activity = [];
	items.forEach((it, i) => {
		if (
			!isJsonRecord(it) ||
			typeof it.name !== "string" ||
			!it.name ||
			typeof it.title !== "string" ||
			!it.title ||
			typeof it.description !== "string" ||
			!it.description ||
			typeof it.url !== "string" ||
			!it.url
		) {
			errors.push(`Item ${i + 1}: missing required name/title/description/url`);
			return;
		}
		const fields = [it.keywords, it.for_wikis, it.available_ui_languages];
		if (
			fields.some(
				(value) =>
					value !== undefined &&
					value !== null &&
					(!isJsonArray(value) || !value.every((item) => typeof item === "string"))
			)
		) {
			errors.push(`Item ${i + 1}: expected arrays of strings for keywords, wikis and languages`);
			return;
		}
		if (
			[it.deprecated, it.experimental].some(
				(flag) => flag !== null && flag !== undefined && typeof flag !== "boolean" && flag !== 1 && flag !== 0
			)
		) {
			errors.push(`Item ${i + 1}: expected boolean flags or zero and one`);
			return;
		}
		const existed = Object.hasOwn(m, it.name);
		m[it.name] = stampSyncMeta(
			{
				title: it.title,
				description: it.description,
				url: it.url,
				repository: it.repository || null,
				license: it.license || null,
				toolType: it.tool_type || null,
				keywords: it.keywords || [],
				forWikis: it.for_wikis || [],
				uiLanguages: it.available_ui_languages || [],
				deprecated: Boolean(it.deprecated),
				experimental: Boolean(it.experimental),
				origin: "crawler",
				visibility: "public"
			},
			{ source: SOURCE.local, syncStatus: SYNC_STATUS.evolvedReal }
		);
		if (existed) updated++;
		else added++;
		activity.push({ action: existed ? "crawl-updated" : "crawl-created", name: it.name, title: it.title });
	});
	if (!demoStore.set(DEMO_KEYS.toolNew, m)) return { error: "Unable to save imported tools in this browser." };
	for (const item of activity) logActivity(item.action, item.name, item.title);
	return { added, updated, errors };
}

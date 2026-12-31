// SPDX-License-Identifier: GPL-3.0-or-later
// Real trust signals derived from synchronized Toolhub data — no simulation.
// Listing completeness, curated-list endorsement, freshness, and fit-to-your-context.
// Serves tool users (evaluate/trust) and maintainers (improve-your-listing).
import { reportFailure, runTask } from "./failures.js";
import { isJsonArray, isJsonRecord, parseJson } from "./json.js";
import { backendGetJson, paginate } from "./api.js";
import { onCacheReset } from "./cache-lifetime.js";
import { saveDeviceValue } from "./device-storage.js";
import {
	toolSummaryCacheRead,
	toolSummaryCacheWrite,
	TOOL_SUMMARY_CACHE_KEY,
	TOOL_SUMMARY_CACHE_TTL_MS
} from "./store.js";
import { hasValue } from "./util.js";

/* ---- Listing completeness --------------------------------------------------
   What fraction of the toolinfo a maintainer could fill is actually filled.
   Doubles as a user quality cue and a maintainer checklist. */
/** @type {Array<{ key: string, label: string, ok: (t: Partial<Tool>) => boolean }>} */
const COMPLETENESS_FIELDS = [
	{
		key: "description",
		label: "Description",
		ok: (t) => typeof t.description === "string" && hasValue(t.description) && t.description.length >= 30
	},
	{ key: "url", label: "Tool URL", ok: (t) => hasValue(t.url) },
	{ key: "repository", label: "Source repository", ok: (t) => hasValue(t.repository) },
	{ key: "license", label: "License", ok: (t) => hasValue(t.license) },
	{ key: "keywords", label: "Keywords", ok: (t) => (t.keywords || []).length > 0 },
	{
		key: "audienceOrTask",
		label: "Audience or task tagged",
		ok: (t) => (t.audiences || []).length > 0 || (t.tasks || []).length > 0
	},
	{ key: "docs", label: "Documentation", ok: (t) => hasValue(t.userDocs) || hasValue(t.devDocs) },
	{ key: "icon", label: "Icon", ok: (t) => hasValue(t.icon) },
	{ key: "contact", label: "Issue tracker or feedback", ok: (t) => hasValue(t.bugtracker) || hasValue(t.feedback) }
];
/** @param {Partial<Tool>} t */
export function completeness(t) {
	const items = COMPLETENESS_FIELDS.map((f) => ({ key: f.key, label: f.label, ok: Boolean(f.ok(t)) }));
	const filled = items.filter((i) => i.ok).length;
	return { filled, total: items.length, items };
}

/* ---- Endorsement: curated-list membership ---------------------------------
   The honest "popularity" proxy — how many published lists include the tool.
   Built from the list index. Keep a bounded browser copy because this derived
   map is safe to reuse across deploys and otherwise forces a sequential crawl
   on every fresh SPA process. */
const LIST_MEMBERSHIPS_CACHE_KEY = "toolhub-list-memberships:v1";
const LIST_MEMBERSHIPS_FRESH_MS = 15 * 60 * 1000;
const LIST_MEMBERSHIPS_STALE_MS = 24 * 60 * 60 * 1000;
const LIST_MEMBERSHIPS_MAX_CHARS = 450000;

/** @typedef {Map<string, Array<{ id: string, title: string }>>} Memberships */
/** @typedef {{ map: Memberships, ts: number }} MembershipSnapshot */
/** @type {MembershipSnapshot | null | undefined} */
let memberships;
/** @type {{ts:number, result:Promise<Memberships>} | undefined} */
let membershipRequest;
let membershipGeneration = 0;

/** @param {number} ts @param {number} now @param {number} ttl */
function withinAge(ts, now, ttl) {
	return ts <= now && now - ts <= ttl;
}

/** @returns {MembershipSnapshot | null} */
function readMembershipCache() {
	try {
		const text = localStorage.getItem(LIST_MEMBERSHIPS_CACHE_KEY);
		if (!text || text.length > LIST_MEMBERSHIPS_MAX_CHARS) return null;
		const raw = parseJson(text);
		if (!isJsonRecord(raw) || typeof raw.ts !== "number" || !isJsonArray(raw.entries)) return null;
		if (!withinAge(raw.ts, Date.now(), LIST_MEMBERSHIPS_STALE_MS)) return null;
		const map = new Map();
		for (const entry of raw.entries) {
			if (!isJsonArray(entry) || typeof entry[0] !== "string" || !isJsonArray(entry[1])) continue;
			const lists = [];
			for (const list of entry[1]) {
				if (
					!isJsonRecord(list) ||
					(typeof list.id !== "string" && typeof list.id !== "number") ||
					typeof list.title !== "string"
				) {
					continue;
				}
				lists.push({ id: String(list.id), title: list.title });
			}
			map.set(entry[0], lists);
		}
		return { map, ts: raw.ts };
	} catch {
		reportFailure("membership-cache-read");
		return null;
	}
}

function currentMemberships() {
	if (memberships === undefined) memberships = readMembershipCache();
	if (memberships && !withinAge(memberships.ts, Date.now(), LIST_MEMBERSHIPS_STALE_MS)) memberships = null;
	return memberships;
}

/** @param {Memberships} map @param {number} ts */
function publishMemberships(map, ts) {
	memberships = { map, ts };
	try {
		const payload = JSON.stringify({ ts, entries: [...map] });
		if (payload.length <= LIST_MEMBERSHIPS_MAX_CHARS) {
			saveDeviceValue(LIST_MEMBERSHIPS_CACHE_KEY, payload);
		} else {
			localStorage.removeItem(LIST_MEMBERSHIPS_CACHE_KEY);
		}
	} catch {
		reportFailure("membership-cache-write");
	}
}

async function buildMemberships() {
	const map = new Map();
	const lists = await paginate("/lists/", {}, { pageSize: 50, maxPages: 10, requireComplete: true });
	for (const l of lists) {
		if (l.published === false) continue; // count only public/curated lists
		// Stryker disable next-line ArrayDeclaration: the `|| []` fallback only triggers for tool-less lists; a non-empty fallback array's string element has no `.name`, so it is skipped by the `if (!name)` guard — same result as the empty fallback.
		for (const tool of isJsonArray(l.tools) ? l.tools : []) {
			if (!isJsonRecord(tool)) continue;
			const name = tool.name;
			if (!name) continue;
			if (!map.has(name)) map.set(name, []);
			map.get(name).push({ id: l.id, title: l.title || "Untitled list" });
		}
	}
	return map;
}
/**
 * @param {unknown} endorsements
 * @param {number} [ts] Time of the source response, including a cached home snapshot.
 */
export function seedListMemberships(endorsements, ts = Date.now()) {
	if (!isJsonRecord(endorsements) || !withinAge(ts, Date.now(), LIST_MEMBERSHIPS_STALE_MS)) return;
	const cached = currentMemberships();
	if (cached && ts < cached.ts) return;
	const map = new Map();
	for (const [name, lists] of Object.entries(endorsements)) {
		if (
			name &&
			isJsonArray(lists) &&
			lists.every(
				(item) =>
					isJsonRecord(item) &&
					(typeof item.id === "string" || typeof item.id === "number") &&
					typeof item.title === "string"
			)
		) {
			map.set(name, lists);
		}
	}
	if (map.size === 0) return;
	if (membershipRequest && ts >= membershipRequest.ts) membershipRequest = undefined;
	publishMemberships(map, ts);
}

// Reuse a single crawl. A newer seed or reset revokes its right to publish.
// A failed crawl is retryable and does not replace a usable stale result.
export function listMemberships() {
	const cached = currentMemberships();
	if (cached && withinAge(cached.ts, Date.now(), LIST_MEMBERSHIPS_FRESH_MS)) return Promise.resolve(cached.map);
	if (!membershipRequest) {
		const ts = Date.now();
		const generation = membershipGeneration;
		const request = buildMemberships()
			.then((map) => {
				if (membershipRequest?.result === request) publishMemberships(map, ts);
			})
			.catch(() => {
				if (membershipRequest?.result === request) {
					reportFailure(cached ? "membership-refresh" : "membership-read");
				}
			})
			.then(() => {
				if (membershipRequest?.result === request) membershipRequest = undefined;
				return generation === membershipGeneration ? (currentMemberships()?.map ?? new Map()) : new Map();
			});
		membershipRequest = { ts, result: request };
	}
	return cached ? Promise.resolve(cached.map) : membershipRequest.result;
}
/**
 * @param {string} name
 * @param {Map<string, Array<{ id: string, title: string }>> | null} map
 */
export function endorsementOf(name, map) {
	const lists = map?.get(name) || [];
	return { count: lists.length, lists };
}

/** @param {{ id: string, title: string }[]} lists */
function endorsementFingerprint(lists) {
	/** @type {[string, string][]} */
	const pairs = lists.map((list) => [String(list.id), list.title]);
	return JSON.stringify(pairs.sort(([a], [b]) => a.localeCompare(b)));
}

/* ---- Fit to your context --------------------------------------------------
   Honest local personalization: who you are / where you work. Stored on its own
   key so it persists independently of the experimental Lane-B overlay (and is
   never wiped by overlay/account cleanup). Fit is an EXPLICIT match (a tool that names
   your wiki or your audience), so the cue stays meaningful rather than universal. */
const CONTEXT_KEY = "toolhub-context";
/** @returns {UserContext} */
export function getUserContext() {
	try {
		const raw = parseJson(localStorage.getItem(CONTEXT_KEY) || "{}");
		if (!isJsonRecord(raw)) return {};
		const context = {};
		if (typeof raw.wiki === "string") context.wiki = raw.wiki;
		if (typeof raw.role === "string") context.role = raw.role;
		return context;
	} catch {
		return {};
	}
}
/** @param {UserContext | null | undefined} ctx */
export function setUserContext(ctx) {
	try {
		if (ctx && (ctx.wiki || ctx.role)) {
			saveDeviceValue(CONTEXT_KEY, JSON.stringify({ wiki: ctx.wiki || "", role: ctx.role || "" }));
		} else {
			localStorage.removeItem(CONTEXT_KEY);
		}
	} catch {
		reportFailure("context-save", true);
	}
}
/** @param {UserContext} [c] */
export function hasContext(c = getUserContext()) {
	return Boolean(c.wiki || c.role);
}
// Wiki match is explicit: an exact id, or a "*.suffix" family entry (e.g.
// "*.wikipedia.org" fits "en.wikipedia.org"). "*" (all wikis) is NOT a specific
// fit, so the cue stays meaningful instead of matching everything.
/**
 * @param {string[] | undefined} forWikis
 * @param {string} wiki
 */
export function wikiMatches(forWikis, wiki) {
	return (forWikis ?? []).some((w) => w === wiki || (w.startsWith("*.") && wiki.endsWith(w.slice(1))));
}
/**
 * @param {Partial<Pick<Tool,"forWikis"|"audiences">>} t
 * @param {UserContext} [ctx]
 */
export function fitsContext(t, ctx) {
	const activeCtx = ctx || getUserContext();
	const wiki = activeCtx.wiki ? wikiMatches(t.forWikis, activeCtx.wiki) : false;
	const role = activeCtx.role ? (t.audiences ?? []).includes(activeCtx.role) : false;
	return { wiki, role, fits: wiki || role };
}

/* ---- View helpers (shared by the card-grid views) ------------------------- */
// Partition by fit without changing the order within either group.
/** @param {Tool[]} tools @param {UserContext} [ctx] */
export function rankFitsFirst(tools, ctx = getUserContext()) {
	if (!hasContext(ctx)) return tools;
	const matches = [];
	const rest = [];
	for (const tool of tools) {
		if (fitsContext(tool, ctx).fits) matches.push(tool);
		else rest.push(tool);
	}
	for (const tool of rest) matches.push(tool);
	return matches;
}
// Attach `.endorsement` to each tool from the current membership map.
/**
 * @param {Tool[]} tools
 * @param {{ defer?: boolean }} [opts]
 */
export async function attachEndorsements(tools, opts = {}) {
	const generation = membershipGeneration;
	if (opts.defer) {
		const initial = currentMemberships()?.map ?? new Map();
		for (const tool of tools) tool.endorsement = endorsementOf(tool.name, initial);
		// A cold membership cache must never hold up a route. listMemberships()
		// deduplicates the crawl; repaint only if a badge visible on this route
		// actually changed. Unconditional events made each repaint request another
		// repaint even though the memoized membership map was already current.
		const ready = listMemberships();
		runTask(
			"endorsement-refresh",
			(membershipRequest?.result ?? ready).then(() => {
				if (generation !== membershipGeneration) return;
				const fresh = currentMemberships()?.map ?? new Map();
				if (fresh === initial) return;
				let changed = false;
				for (const tool of tools) {
					const after = endorsementOf(tool.name, fresh);
					if (!changed) {
						const before = initial.get(tool.name) || [];
						changed =
							before.length !== after.count ||
							(after.count > 0 &&
								before !== after.lists &&
								endorsementFingerprint(before) !== endorsementFingerprint(after.lists));
					}
					tool.endorsement = after;
				}
				if (changed && typeof document !== "undefined") {
					document.dispatchEvent(new CustomEvent("toolhub:endorsements-refresh"));
				}
			}),
			false
		);
		return tools;
	}
	await listMemberships();
	if (generation !== membershipGeneration) return tools;
	const lm = currentMemberships()?.map ?? null;
	for (const t of tools) t.endorsement = endorsementOf(t.name, lm);
	return tools;
}

const EVOLVED_SUMMARY_TTL_MS = 5 * 60 * 1000;
/* How long to leave a not-yet-materialized summary alone. Long enough that a
   render loop cannot form, short enough that the background builder's results
   still show up on the next navigation. */
const EVOLVED_SUMMARY_MISSING_BACKOFF_MS = 60 * 1000;
/* How long a route may wait for summaries it does not already have before
   painting without them. The endpoint reads only local data, so this covers a
   normal round trip with room to spare while staying well inside the page's
   own load budget. */
export const EVOLVED_SUMMARY_GRACE_MS = 250;
const EVOLVED_SUMMARY_BATCH_SIZE = 24;
const EVOLVED_SUMMARY_IDLE_TIMEOUT_MS = 2200;
const EVOLVED_SUMMARY_IDLE_FALLBACK_MS = 700;
/* Summaries are served in two shapes. A card needs the score and the
   calculation popover; the tool page additionally needs the maintainer record,
   which is the bulk of the payload. Entries record which shape they hold so a
   card-view hit can never satisfy the detail page. */
const SUMMARY_VIEW_CARD = "card";
export const SUMMARY_VIEW_FULL = "full";
/** @lintignore exported for tests/unit/signals-summary-hydration.test.mjs, which reaches this module through a dynamic import with a computed specifier that knip cannot resolve. */
export const EVOLVED_SUMMARY_CACHE_MAX = 250;
const EVOLVED_SUMMARY_MISSING_MAX = 500;
const EVOLVED_SUMMARY_PENDING_MAX = 500;
const EVOLVED_SUMMARY_VISIBLE_MAX = 50;
const EVOLVED_SUMMARY_CONCURRENCY = 3;
/** @typedef {{summary: Record<string, unknown>, ts: number}} DatedSummary */
/** @typedef {DatedSummary & {view:string, full?:DatedSummary}} SummaryEntry */
/** @type {Map<string, SummaryEntry>} */
const evolvedSummaryCache = new Map();
/** @type {Map<string, number>} */
const evolvedSummaryMissing = new Map();
let evolvedSummaryHydrated = false;
let summaryGeneration = 0;

/** @param {string} name @param {number} now */
function currentSummary(name, now) {
	const entry = evolvedSummaryCache.get(name);
	if (!entry) return;
	if (!withinAge(entry.ts, now, TOOL_SUMMARY_CACHE_TTL_MS)) {
		evolvedSummaryCache.delete(name);
		return;
	}
	if (entry.full && !withinAge(entry.full.ts, now, TOOL_SUMMARY_CACHE_TTL_MS)) delete entry.full;
	return entry;
}

/** @param {SummaryEntry | undefined} entry @param {string} view */
function summaryForView(entry, view) {
	return entry?.view === SUMMARY_VIEW_CARD && view === SUMMARY_VIEW_FULL ? entry.full : entry;
}

// A fresh card must not re-date a previous full record, or lose its breakdown.
// Keep the full projection with its own deadline until a newer full arrives.
/** @param {string} name @param {SummaryEntry} next @param {boolean} [keepCard] */
function storeEvolvedSummary(name, next, keepCard = false) {
	const previous = currentSummary(name, Date.now());
	const before = summaryForView(previous, next.view);
	if (before && before.ts > next.ts) return false;
	if (next.view === SUMMARY_VIEW_CARD) {
		const full = summaryForView(previous, SUMMARY_VIEW_FULL);
		if (full) next.full = { summary: full.summary, ts: full.ts };
	} else if (previous && (previous.ts > next.ts || keepCard)) {
		previous.full = { summary: next.summary, ts: next.ts };
		return !before || !sameSummary(before.summary, next.summary);
	}
	evolvedSummaryCache.delete(name);
	evolvedSummaryCache.set(name, next);
	if (evolvedSummaryCache.size > EVOLVED_SUMMARY_CACHE_MAX) {
		let oldest = Infinity;
		let victim = name;
		for (const [key, entry] of evolvedSummaryCache) {
			if (entry.ts < oldest) {
				victim = key;
				oldest = entry.ts;
			}
		}
		evolvedSummaryCache.delete(victim);
	}
	return !before || !sameSummary(before.summary, next.summary);
}

// Storage selects newest first. Insert oldest first so equal timestamps evict
// hydrated records before later live seeds. Legacy summaries were always full.
function hydrateEvolvedSummaries() {
	if (evolvedSummaryHydrated) return;
	evolvedSummaryHydrated = true;
	const now = Date.now();
	const entries = Object.entries(toolSummaryCacheRead()).sort(([, a], [, b]) => a.ts - b.ts);
	for (const [name, entry] of entries) {
		const view = entry.view ?? SUMMARY_VIEW_FULL;
		if (!name || (view !== SUMMARY_VIEW_CARD && view !== SUMMARY_VIEW_FULL)) continue;
		/** @type {SummaryEntry} */
		const stored = { summary: entry.summary, ts: entry.ts, view };
		const full = "full" in entry ? entry.full : null;
		if (
			view === SUMMARY_VIEW_CARD &&
			isJsonRecord(full) &&
			isJsonRecord(full.summary) &&
			typeof full.ts === "number" &&
			full.ts <= stored.ts &&
			withinAge(full.ts, now, TOOL_SUMMARY_CACHE_TTL_MS)
		) {
			stored.full = { summary: full.summary, ts: full.ts };
		}
		evolvedSummaryCache.set(name, stored);
	}
}

/** @type {(() => void) | undefined} */
let cancelSummarySave;
function persistEvolvedSummaries() {
	cancelSummarySave ??= scheduleIdle(() => {
		cancelSummarySave = undefined;
		toolSummaryCacheWrite(Object.fromEntries(evolvedSummaryCache));
	});
}

/**
 * @param {unknown} a
 * @param {unknown} b
 * @returns {boolean}
 */
function sameSummary(a, b) {
	try {
		return JSON.stringify(a) === JSON.stringify(b);
	} catch {
		return false;
	}
}
// One queue across routes, including work promoted from idle to immediate.
// Only the job still owning a (view, name) pair may publish a result.
/** @typedef {{name:string, key:string, view:string, ts:number, state:"idle"|"ready"|"active", keepCard?:boolean, emitWhen?:()=>boolean, done:Promise<void>, finish:()=>void}} SummaryJob */
/** @type {Map<string, SummaryJob>} */
const summaryJobs = new Map();
/** @type {Set<AbortController>} */
const activeSummaryBatches = new Set();
/** @type {(() => void) | undefined} */
let cancelSummaryDrain;

/**
 * @param {unknown} summaries
 * @param {number} [ts] Time of the source response, including a cached home snapshot.
 */
export function seedEvolvedSummaries(summaries, ts = Date.now()) {
	if (!isJsonRecord(summaries) || !withinAge(ts, Date.now(), TOOL_SUMMARY_CACHE_TTL_MS)) return;
	hydrateEvolvedSummaries();
	let seeded = false;
	for (const [name, summary] of Object.entries(summaries)) {
		if (!name || !isJsonRecord(summary)) continue;
		const existing = currentSummary(name, Date.now());
		if (existing && existing.ts > ts) continue;
		const key = `${SUMMARY_VIEW_CARD}:${name}`;
		const card = summaryJobs.get(key);
		if (card && card.ts <= ts) finishSummaryJob(card);
		// If both responses share a clock tick, the later seed still owns
		// the card. The pending detail request can fill in its own shape.
		const full = summaryJobs.get(`${SUMMARY_VIEW_FULL}:${name}`);
		if (full?.state === "active" && full.ts <= ts) full.keepCard = true;
		evolvedSummaryMissing.delete(key);
		storeEvolvedSummary(name, { summary, ts, view: SUMMARY_VIEW_CARD });
		seeded = true;
	}
	if (seeded) persistEvolvedSummaries();
}

/** @param {string} key @param {number} at */
function rememberMissingSummary(key, at) {
	evolvedSummaryMissing.delete(key);
	evolvedSummaryMissing.set(key, at);
	if (evolvedSummaryMissing.size > EVOLVED_SUMMARY_MISSING_MAX) {
		const oldest = evolvedSummaryMissing.keys().next().value;
		if (oldest !== undefined) evolvedSummaryMissing.delete(oldest);
	}
}

/** @param {string[]} names */
function emitEvolvedSummaryRefresh(names) {
	if (typeof document === "undefined" || typeof CustomEvent === "undefined") return;
	document.dispatchEvent(new CustomEvent("toolhub:evolved-summaries-refresh", { detail: { names } }));
}

/** @param {() => void} callback */
function scheduleIdle(callback) {
	const generation = summaryGeneration;
	function run() {
		if (generation === summaryGeneration) callback();
	}
	if (typeof requestIdleCallback === "function") {
		const handle = requestIdleCallback(run, { timeout: EVOLVED_SUMMARY_IDLE_TIMEOUT_MS });
		return () => {
			if (typeof cancelIdleCallback === "function") cancelIdleCallback(handle);
		};
	}
	const handle = setTimeout(run, EVOLVED_SUMMARY_IDLE_FALLBACK_MS);
	return () => clearTimeout(handle);
}

/** @param {SummaryJob} job */
function finishSummaryJob(job) {
	if (summaryJobs.get(job.key) !== job) return;
	summaryJobs.delete(job.key);
	job.finish();
}

// Prefer visible work over older idle work when the queue is full.
function reserveSummarySlot() {
	if (summaryJobs.size < EVOLVED_SUMMARY_PENDING_MAX) return true;
	for (const job of summaryJobs.values()) {
		if (job.state !== "idle") continue;
		finishSummaryJob(job);
		return true;
	}
	return false;
}

/**
 * @param {string[]} names
 * @param {string} view
 * @param {boolean} idle
 * @param {(() => boolean) | undefined} emitWhen
 */
function refreshEvolvedSummaries(names, view, idle, emitWhen) {
	const pending = [];
	for (const name of names) {
		const key = `${view}:${name}`;
		let job = summaryJobs.get(key);
		if (!job) {
			if (!reserveSummarySlot()) continue;
			/** @type {()=>void} */
			let finish = () => undefined;
			/** @type {Promise<void>} */
			const done = new Promise((resolve) => {
				finish = resolve;
			});
			job = { key, name, view, ts: Date.now(), state: "idle", done, finish };
			summaryJobs.set(key, job);
		}
		if (!idle && job.state === "idle") job.state = "ready";
		job.emitWhen ??= emitWhen;
		pending.push(job.done);
	}
	if (idle) {
		cancelSummaryDrain ??= scheduleIdle(() => {
			cancelSummaryDrain = undefined;
			for (const job of summaryJobs.values()) if (job.state === "idle") job.state = "ready";
			drainSummaryJobs();
		});
	} else {
		drainSummaryJobs();
	}
	return Promise.all(pending);
}

function drainSummaryJobs() {
	while (activeSummaryBatches.size < EVOLVED_SUMMARY_CONCURRENCY) {
		/** @type {SummaryJob[]} */
		const batch = [];
		for (const job of summaryJobs.values()) {
			if (job.state !== "ready" || (batch[0] && batch[0].view !== job.view)) continue;
			job.state = "active";
			job.ts = Date.now();
			batch.push(job);
			if (batch.length === EVOLVED_SUMMARY_BATCH_SIZE) break;
		}
		if (!batch[0]) break;
		const controller = new AbortController();
		activeSummaryBatches.add(controller);
		runTask(
			"summary-refresh",
			refreshEvolvedSummaryBatch(batch, batch[0].view, controller.signal).finally(() => {
				for (const job of batch) finishSummaryJob(job);
				if (activeSummaryBatches.delete(controller)) drainSummaryJobs();
			}),
			false
		);
	}
}

/** @param {SummaryJob[]} batch @param {string} view @param {AbortSignal} signal */
async function refreshEvolvedSummaryBatch(batch, view, signal) {
	const params = new URLSearchParams({ names: batch.map((job) => job.name).join(","), view });
	let data;
	try {
		data = await backendGetJson(`/v1/tools/summaries/?${params.toString()}`, signal);
	} catch (error) {
		if (signal.aborted) return;
		throw error;
	}
	if (signal.aborted) return;
	if (!isJsonRecord(data?.results)) throw new TypeError("Unavailable summary batch");
	const updated = [];
	let stored = false;
	for (const job of batch) {
		if (summaryJobs.get(job.key) !== job) continue;
		const { name, ts } = job;
		const summary = data.results[name];
		if (!isJsonRecord(summary)) {
			// Only a successful batch can confirm a missing name. Do not retry
			// it on every refresh event while the backend is still building it.
			if (!Object.hasOwn(data.results, name)) rememberMissingSummary(job.key, Date.now());
			continue;
		}
		evolvedSummaryMissing.delete(job.key);
		const changed = storeEvolvedSummary(name, { summary, ts, view }, job.keepCard);
		stored = true;
		if (changed && job.emitWhen?.()) updated.push(name);
	}
	if (stored) persistEvolvedSummaries();
	if (updated.length > 0) emitEvolvedSummaryRefresh(updated);
}

/** @param {{listsOnly?:boolean}} [options] */
export function resetSignalCaches({ listsOnly = false } = {}) {
	membershipGeneration++;
	memberships = null;
	membershipRequest = undefined;
	clearSignalStorage(LIST_MEMBERSHIPS_CACHE_KEY);
	if (listsOnly) return;
	summaryGeneration++;
	cancelSummaryDrain?.();
	cancelSummarySave?.();
	cancelSummaryDrain = undefined;
	cancelSummarySave = undefined;
	for (const request of activeSummaryBatches) request.abort();
	activeSummaryBatches.clear();
	for (const job of summaryJobs.values()) finishSummaryJob(job);
	evolvedSummaryCache.clear();
	evolvedSummaryMissing.clear();
	evolvedSummaryHydrated = true;
	clearSignalStorage(TOOL_SUMMARY_CACHE_KEY);
}

/** @param {string} key */
function clearSignalStorage(key) {
	try {
		localStorage.removeItem(key);
	} catch {
		reportFailure("cache-clear");
	}
}

onCacheReset((kind) => resetSignalCaches({ listsOnly: kind === "list" }));

/**
 * Attach local Evolved health/maintainer summaries for visible tool cards.
 * The endpoint reads only Evolved's local database, so this never blocks on
 * official Toolhub after the canonical/summary cache has been populated.
 * Only the name is read, so a caller that has one before it has the record —
 * the tool route, which takes it from the URL — can start this early.
 *
 * `graceMs` is the cache-first mode: whatever is already known attaches
 * synchronously, the rest is given a short bounded wait so it can make the
 * first paint, and anything slower than that arrives as a normal background
 * refresh. Use it on routes that render tool cards; it degrades to today's
 * deferred behaviour rather than holding up the page.
 * @template {{ name: string, evolvedSummary?: Tool["evolvedSummary"] }} T
 * @param {T[]} tools
 * @param {{ waitForFresh?: boolean, defer?: boolean, graceMs?: number, view?: string }} [opts]
 * @returns {Promise<T[]>}
 */
export async function attachEvolvedSummaries(tools, opts = {}) {
	/** @type {Set<string>} */
	const names = new Set();
	for (const tool of tools) {
		if (tool.name) names.add(tool.name);
		if (names.size === EVOLVED_SUMMARY_VISIBLE_MAX) break;
	}
	if (names.size === 0) return tools;
	hydrateEvolvedSummaries();
	const view = opts.view === SUMMARY_VIEW_FULL ? SUMMARY_VIEW_FULL : SUMMARY_VIEW_CARD;
	const generation = summaryGeneration;
	function attach() {
		const now = Date.now();
		for (const tool of tools) {
			const cached = summaryForView(currentSummary(tool.name, now), view);
			if (cached) tool.evolvedSummary = cached.summary;
			else delete tool.evolvedSummary;
		}
	}
	attach();
	const now = Date.now();
	const stale = [];
	for (const name of names) {
		const cached = summaryForView(currentSummary(name, now), view);
		if (cached && withinAge(cached.ts, now, EVOLVED_SUMMARY_TTL_MS)) continue;
		const askedAt = evolvedSummaryMissing.get(`${view}:${name}`);
		if (askedAt !== undefined && withinAge(askedAt, now, EVOLVED_SUMMARY_MISSING_BACKOFF_MS)) continue;
		stale.push(name);
	}
	if (stale.length === 0) return tools;
	if (opts.graceMs !== undefined) {
		let late = false;
		const pending = refreshEvolvedSummaries(stale, view, false, () => late);
		/** @type {ReturnType<typeof setTimeout> | undefined} */
		let timer;
		await Promise.race([
			pending.finally(() => clearTimeout(timer)),
			new Promise((resolve) => {
				timer = setTimeout(resolve, opts.graceMs);
			})
		]);
		late = true;
	} else if (opts.waitForFresh) {
		await refreshEvolvedSummaries(stale, view, false, undefined);
	} else {
		runTask(
			"summary-refresh",
			refreshEvolvedSummaries(stale, view, opts.defer !== false, () => true),
			false
		);
		return tools;
	}
	if (generation === summaryGeneration) attach();
	return tools;
}

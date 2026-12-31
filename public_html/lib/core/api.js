// SPDX-License-Identifier: GPL-3.0-or-later
import { onCacheReset, resetCaches, cacheRevision } from "./cache-lifetime.js";
import { reportFailure, runTask } from "./failures.js";
import { BackendError, WriteTimeoutError } from "./backend-errors.js";
export { backendErrorMessage, backendErrorExplanation } from "./backend-errors.js";
import { isJsonRecord, isJsonArray, parseJson } from "./json.js";
import { INDEX, isNewTool, newToolBase, normalizeTool, readTool, toolBatch } from "./tool-normalizer.js";
import {
	API_BASE,
	API_PERSISTENT_MAX_AGE_MS,
	API_PERSIST_FALLBACK_MS,
	API_PERSIST_IDLE_TIMEOUT_MS,
	API_STORAGE_MAX_CHARS,
	API_STORAGE_MAX_ENTRIES,
	API_STORAGE_TOTAL_MAX_CHARS,
	LIST_COLLECTION_PATH,
	RECENT_COLLECTION_PATH,
	SERVER_CACHE_HEADER,
	SERVER_STALE_CACHE,
	SERVER_STALE_FOLLOWUP_MS,
	apiCachePolicy,
	apiPath,
	backendGetFreshMs,
	cleanCacheId,
	matchesListCache,
	matchesToolCache,
	objectStringValue
} from "./api-cache-policy.js";
import { markFrontendTiming, markFrontendTimingOnce } from "./diagnostics.js";
import { signedIn } from "./session.js";
import {
	advancePublicRevision,
	publicCacheRevision,
	publicApiCacheClear,
	publicApiCacheLoad,
	publicApiCacheSave,
	recentOwnerCacheDelete
} from "./store.js";

export { INDEX, isNewTool, normalizeList } from "./tool-normalizer.js";

export const READ_TIMEOUT_MS = 12_000;
// Allow for multiple upstream operations (Toolhub's request timeout is 20s).
export const WRITE_TIMEOUT_MS = 60_000;

/** @typedef {Promise<Response> & {controller?: AbortController, expiry?: number}} Preflight */
function shellReads() {
	return /** @type {{ __preflight?: Map<string, Preflight> }} */ (globalThis).__preflight;
}

/**
 * A read index.html started before this bundle existed.
 *
 * The shell knows the route while app.js is still downloading, so for the few
 * pages whose first paint waits on one slow read it issues that read straight
 * away and parks the promise on `window` (see the route-hints block there).
 * Claiming it here, at the transport layer, rather than at apiGet's level means
 * every caching, retry, timing and stale-revalidate decision above stays
 * exactly where it was: the shell contributes a head start, not a second code
 * path through the API.
 *
 * Single use. A Response body can only be read once, and a retry after a failed
 * preflight has to go back to the network rather than replay the failure.
 * @param {RequestInfo | URL} input
 * @returns {Preflight | undefined}
 */
function takePreflight(input) {
	const started = shellReads();
	if (!started || typeof input !== "string") return undefined;
	const warm = started.get(input);
	if (warm) {
		started.delete(input);
		if (warm.expiry !== undefined) clearTimeout(warm.expiry);
	}
	return warm;
}

/** @param {Response} response */
function discardResponseBody(response) {
	const body = response.body;
	if (!body || response.bodyUsed || body.locked || typeof body.cancel !== "function") return;
	try {
		runTask("response-close", Promise.resolve(body.cancel()), false);
	} catch {
		reportFailure("response-close");
	}
}

/** @param {(url: string) => boolean} predicate */
function retireShellReads(predicate) {
	const started = shellReads();
	if (!started) return;
	for (const url of started.keys()) {
		if (!predicate(url)) continue;
		const warm = takePreflight(url);
		if (!warm) continue;
		warm.controller?.abort();
		// An older shell may lack a controller. Release a late response as well.
		// Only abandoned reads take this path. Claimed failures reach their caller.
		warm.then(discardResponseBody, () => undefined);
	}
}

/**
 * Stop one subscriber even if the underlying operation is shared or ignores
 * its signal. A continuing request always has a rejection handler.
 * @template T
 * @param {Promise<T>} request
 * @param {AbortSignal} [signal]
 * @returns {Promise<T>}
 */
function observeRequest(request, signal) {
	if (!signal) return request;
	return new Promise((resolve, reject) => {
		const stop = () => reject(signal.reason);
		if (signal.aborted) stop();
		else signal.addEventListener("abort", stop, { once: true });
		request.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
	});
}

/**
 * Own the reader so abort also closes streams supplied by an earlier shell
 * or a custom requester. Cancelling response.body after json() has locked it
 * cannot interrupt an unfinished read.
 * @param {Response} response
 * @param {AbortSignal} signal
 * @param {"json"|"text"} [format]
 * @returns {Promise<unknown>}
 */
async function readResponseBody(response, signal, format = "json") {
	if (!response.body?.getReader) {
		const release = () => discardResponseBody(response);
		signal.addEventListener("abort", release, { once: true });
		try {
			return await (format === "text" ? response.text() : response.json());
		} finally {
			signal.removeEventListener("abort", release);
			if (!signal.aborted) release();
		}
	}
	const reader = response.body.getReader();
	const cancel = () => {
		reader.cancel(signal.reason).catch((error) => {
			// A native fetch may have already errored its stream on this same abort.
			if (error === signal.reason || (isJsonRecord(error) && error.name === "AbortError")) return;
			reportFailure("response-close");
		});
	};
	signal.addEventListener("abort", cancel, { once: true });
	try {
		const decoder = new TextDecoder();
		let text = "";
		for (;;) {
			// eslint-disable-next-line no-await-in-loop -- The next stream chunk depends on this reader position.
			const { value, done } = await reader.read();
			signal.throwIfAborted();
			if (done) break;
			text += decoder.decode(value, { stream: true });
		}
		text += decoder.decode();
		return format === "text" ? text : parseJson(text);
	} finally {
		signal.removeEventListener("abort", cancel);
		reader.releaseLock();
	}
}

/**
 * Keep the same deadline and caller cancellation from dispatch through the
 * last body byte. The raw Response API explicitly transfers ownership at headers.
 * @template T
 * @param {RequestInfo | URL} input
 * @param {RequestInit} init
 * @param {(response: Response, signal: AbortSignal) => T | Promise<T>} consume
 * @param {boolean} [write]
 * @param {() => Promise<Response>} [requester]
 * @returns {Promise<T>}
 */
async function requestWithDeadline(input, init, consume, write = false, requester) {
	const callerSignal = init.signal;
	callerSignal?.throwIfAborted();
	const warm = write || requester ? undefined : takePreflight(input);
	const controller = warm?.controller ?? new AbortController();
	const abortFromCaller = () => controller.abort(callerSignal?.reason);
	callerSignal?.addEventListener("abort", abortFromCaller, { once: true });
	const timer = setTimeout(
		() => {
			controller.abort(write ? new WriteTimeoutError() : new DOMException("Read timed out", "TimeoutError"));
		},
		write ? WRITE_TIMEOUT_MS : READ_TIMEOUT_MS
	);
	try {
		const request = warm ?? requester?.() ?? fetch(input, { ...init, signal: controller.signal });
		const result = request.then((response) => {
			if (controller.signal.aborted) {
				discardResponseBody(response);
				throw controller.signal.reason;
			}
			return consume(response, controller.signal);
		});
		return await observeRequest(result, controller.signal);
	} finally {
		clearTimeout(timer);
		callerSignal?.removeEventListener("abort", abortFromCaller);
	}
}

/**
 * @param {RequestInfo | URL} input
 * @param {RequestInit} [init]
 * @returns {Promise<Response>}
 */
export function fetchRead(input, init = {}) {
	return requestWithDeadline(input, init, (response) => response);
}

/* ================================================================= LOCAL CATALOG API
   Every product read comes from the same-origin, versioned local replica.
   Toolhub network access belongs to scheduled synchronization and authenticated
   writes; it is never part of rendering a page. */
/* Browser cache for anonymous local-catalog GET reads. Keyed by full
   same-origin catalog URL. Hot entries live in memory; a bounded public-data copy
   also lives in localStorage so hard refreshes can render useful content before
   the live API refresh finishes. /v1 session, OAuth, overlay, and write calls use
   the backend* helpers below and never enter this cache. */
/* These mirror the server policy in proxy/backend/api_cache.py — the shared
   cache invalidates on Toolhub's recent-change feed, so freshness is a backstop
   rather than the mechanism, and short windows only bought revalidations.
   tests/proxy/test_app.py fails if the two sides drift apart. */
/** @typedef {Record<string,unknown> & {results?: unknown[]}} Reply */

/** @param {unknown} data @param {string} url @returns {data is Reply} */
function validReply(data, url) {
	if (!isJsonRecord(data)) return false;
	if (data.results === undefined) return true;
	if (!isJsonArray(data.results)) return false;
	// Generic extension endpoints can return scalar result lists.
	const path = url.slice(API_BASE.length);
	return !/^\/(?:tools|lists|search|crawler|auditlogs|recent)\//.test(path) || data.results.every(isJsonRecord);
}

/** @param {unknown} data @param {string} url */
function readReply(data, url) {
	if (!validReply(data, url)) throw new TypeError("Invalid collection response");
	return data;
}

/** @type {Map<string,{data:Reply,ts:number}>} */
const apiCache = new Map(); // url -> { data, ts }
/** @type {Map<string,Promise<Reply>>} */
const apiInflight = new Map(); // url -> Promise<data>
/* The landing page is one composed payload now, so a refresh repaint would
   otherwise refetch the whole thing. Matches the server's own freshness. */
/** @type {Map<string,{data:Record<string,unknown>|null,ts:number}>} */
const backendGetCache = new Map(); // path -> { data, ts }
/** @type {Map<string,Promise<Record<string,unknown>|null>>} */
const backendGetInflight = new Map(); // path -> Promise<data>
/** @type {Map<string, ReturnType<typeof setTimeout>>} */
const apiServerStaleFollowups = new Map();
/** @type {Set<string>} */
const activeRefreshes = new Set();
// A tool read can outlive its shared fetch while waiting for a projection.
let toolGeneration = 0;
let apiCacheLoaded = false;
let diskRevision = "";
/** @type {{idle: boolean, handle: number} | null} */
let apiPersistence = null;

/**
 * Keep process-local caches bounded as well as their localStorage projection.
 * Search and detail URLs are user-generated, so expiring entries only when the
 * same URL is requested lets a long-lived SPA session retain every query ever
 * entered. Map insertion order gives us a small FIFO eviction policy without
 * retaining a second bookkeeping structure.
 * @template Value
 * @param {Map<string, Value>} cache
 * @param {string} key
 * @param {Value} value
 */
function setBoundedCacheEntry(cache, key, value) {
	cache.delete(key);
	cache.set(key, value);
	while (cache.size > API_STORAGE_MAX_ENTRIES) {
		const oldest = cache.keys().next().value;
		if (oldest === undefined) break;
		cache.delete(oldest);
	}
}
// Transient failures — a network blip (e.g. ERR_NETWORK_CHANGED on a WiFi/VPN
// switch) or a momentary 5xx (e.g. the webservice restarting on deploy) — would
// otherwise leave the SPA with no data. Retry those a few times with backoff so
// a hiccup self-heals; fail fast on real client errors (4xx).
const RETRYABLE_STATUS = new Set([502, 503, 504]);
const API_RETRIES = 3;
/** @param {number} ms */
function sleep(ms) {
	return new Promise((resolve) => {
		setTimeout(resolve, ms);
	});
}
/** @param {(url: string) => boolean} predicate */
function invalidateApiCacheWhere(predicate) {
	retireShellReads(predicate);
	loadPersistentApiCache();
	diskRevision = advancePublicRevision();
	let removed = 0;
	for (const url of apiCache.keys()) {
		if (predicate(url)) {
			apiCache.delete(url);
			removed += 1;
		}
	}
	for (const url of apiInflight.keys()) {
		if (predicate(url)) apiInflight.delete(url);
	}
	for (const [url, timer] of apiServerStaleFollowups) {
		if (predicate(url)) {
			clearTimeout(timer);
			apiServerStaleFollowups.delete(url);
		}
	}
	cancelApiPersistence();
	writeApiCacheToStorage();
	// Dispatch is synchronous. Do not cancel new reads started by event listeners.
	const cancelling = [...activeRefreshes];
	for (const url of cancelling) {
		if (predicate(url)) emitApiCacheRefresh(url, "cancelled");
	}
	return removed;
}
/** @param {string} url @param {string} state @param {unknown} [error] */
function emitApiCacheRefresh(url, state, error) {
	if (typeof document === "undefined" || typeof CustomEvent === "undefined") return;
	if (state === "start") activeRefreshes.add(url);
	else activeRefreshes.delete(url);
	document.dispatchEvent(
		new CustomEvent("toolhub:api-cache-refresh", {
			detail: { url, state, error }
		})
	);
}
/** @param {{headers?: Pick<Headers, "get">}} res @param {string} name */
function responseHeader(res, name) {
	return typeof res.headers?.get === "function" ? res.headers.get(name) || "" : "";
}
/** @param {string} url */
function scheduleServerStaleFollowup(url) {
	if (apiServerStaleFollowups.has(url)) return;
	while (apiServerStaleFollowups.size >= API_STORAGE_MAX_ENTRIES) {
		const oldest = apiServerStaleFollowups.keys().next().value;
		if (oldest === undefined) break;
		clearTimeout(apiServerStaleFollowups.get(oldest));
		apiServerStaleFollowups.delete(oldest);
	}
	const timer = setTimeout(() => {
		apiServerStaleFollowups.delete(url);
		runTask("cache-refresh", apiFetch(url, { background: true }), false);
	}, SERVER_STALE_FOLLOWUP_MS);
	apiServerStaleFollowups.set(url, timer);
}
function loadPersistentApiCache() {
	const revision = publicCacheRevision();
	if (apiCacheLoaded && revision === diskRevision) return;
	if (apiCacheLoaded) discardApiState();
	diskRevision = revision;
	apiCacheLoaded = true;
	try {
		const now = Date.now();
		for (const [url, entry] of publicApiCacheLoad(API_PERSISTENT_MAX_AGE_MS).sort((a, b) => a[1].ts - b[1].ts)) {
			if (!url.startsWith(`${API_BASE}/`)) continue;
			try {
				const policy = apiCachePolicy(url);
				if (now - entry.ts > policy.freshMs + policy.staleIfErrorMs) continue;
				if (!validReply(entry.data, url)) continue;
				setBoundedCacheEntry(apiCache, url, { data: entry.data, ts: entry.ts });
			} catch {
				reportFailure("cache-entry");
			}
		}
	} catch {
		reportFailure("cache-load");
	}
}
/**
 * Serialize the live cache into a storage payload under a total char budget.
 *
 * Newest first, so the budget is spent on what a reload is most likely to need.
 * Each entry is stringified exactly once and its JSON reused verbatim in the
 * payload — measuring with one JSON.stringify and writing with another meant
 * serializing the whole cache twice.
 * @returns {string}
 */
function serializeApiCache() {
	const fresh = [...apiCache.entries()]
		.filter(([url, entry]) => {
			if (!url.startsWith(API_BASE)) return false;
			const policy = apiCachePolicy(url);
			return Date.now() - entry.ts <= policy.freshMs + policy.staleIfErrorMs;
		})
		.sort((a, b) => b[1].ts - a[1].ts)
		.slice(0, API_STORAGE_MAX_ENTRIES);
	const parts = [];
	const prefix = `{"schemaVersion":1,"revision":${JSON.stringify(diskRevision)},"entries":[`;
	let total = prefix.length + 2;
	for (const [url, entry] of fresh) {
		let dataJson;
		try {
			dataJson = JSON.stringify(entry.data);
		} catch {
			continue; // a payload we cannot serialize is simply not persisted
		}
		if (typeof dataJson !== "string" || dataJson.length > API_STORAGE_MAX_CHARS) continue;
		const part = `[${JSON.stringify(url)},{"data":${dataJson},"ts":${entry.ts}}]`;
		if (total + part.length > API_STORAGE_TOTAL_MAX_CHARS) break;
		parts.push(part);
		total += part.length + 1; // + the joining comma
	}
	return `${prefix}${parts.join(",")}]}`;
}
function cancelApiPersistence() {
	const pending = apiPersistence;
	if (!pending) return;
	apiPersistence = null;
	if (pending.idle) cancelIdleCallback(pending.handle);
	else clearTimeout(pending.handle);
}
function writeApiCacheToStorage() {
	try {
		if (publicCacheRevision() !== diskRevision) return;
		if (!publicApiCacheSave(serializeApiCache())) {
			publicApiCacheClear();
			reportFailure("cache-persist");
		}
	} catch {
		reportFailure("cache-persist");
	}
}
/**
 * Queue one storage write for the next idle moment.
 *
 * This used to run synchronously on every API response: serializing the cache
 * twice and handing localStorage a multi-megabyte string, on the main thread,
 * while the view was rendering. Coalescing means a burst of responses (a route
 * that fetches several endpoints, plus background revalidations) costs one
 * write instead of one per response.
 */
function persistApiCache() {
	if (apiPersistence) return;
	const pending = {
		idle: typeof requestIdleCallback === "function" && typeof cancelIdleCallback === "function",
		handle: 0
	};
	const save = () => {
		if (apiPersistence !== pending) return;
		apiPersistence = null;
		writeApiCacheToStorage();
	};
	apiPersistence = pending;
	pending.handle = pending.idle
		? requestIdleCallback(save, { timeout: API_PERSIST_IDLE_TIMEOUT_MS })
		: setTimeout(save, API_PERSIST_FALLBACK_MS);
}
/**
 * Write any queued cache payload to storage now.
 *
 * A debounced write that only ever runs when the browser is idle would lose the
 * newest responses for anyone who navigates away promptly — the exact visit
 * whose data the next load wants most. Called on pagehide, and by tests that
 * need the write to have happened.
 */
export function flushApiCache() {
	if (!apiPersistence) return;
	cancelApiPersistence();
	writeApiCacheToStorage();
}
if (typeof addEventListener === "function") {
	// pagehide, not unload: it fires for bfcache navigations too, and is the
	// event browsers still guarantee for "the page is going away".
	addEventListener("pagehide", flushApiCache);
}
/**
 * An HTTP-level API failure carrying the upstream status, so callers can tell a
 * genuine 404 (resource absent) from a transient outage (5xx / network) and
 * react differently — e.g. show "not found" vs. propagate to the error boundary.
 */
export class ApiError extends Error {
	/**
	 * @param {number} status
	 * @param {string} url
	 */
	constructor(status, url) {
		super(`API ${status} ${url}`); // message kept stable: tests/log scrapers match it
		this.name = "ApiError";
		this.status = status;
	}
}
/**
 * @param {string} url
 * @param {number} [attempts]
 * @returns {Promise<{ data: Reply, serverCache: string, noStore: boolean }>}
 */
async function fetchJson(url, attempts = API_RETRIES) {
	for (let attempt = 1; ; attempt += 1) {
		const state = { received: false };
		try {
			// eslint-disable-next-line no-await-in-loop -- Retry only after a transient failure of the previous attempt.
			return await requestWithDeadline(url, { headers: { Accept: "application/json" } }, async (res, signal) => {
				state.received = true;
				markFrontendTimingOnce("first-api-response", {
					url,
					status: res.status,
					cache: responseHeader(res, SERVER_CACHE_HEADER)
				});
				if (!res.ok) {
					discardResponseBody(res);
					throw new ApiError(res.status, url);
				}
				return {
					data: readReply(await readResponseBody(res, signal), url),
					serverCache: responseHeader(res, SERVER_CACHE_HEADER),
					noStore: /(?:^|[,\s])no-store\b/i.test(responseHeader(res, "Cache-Control"))
				};
			});
		} catch (error) {
			if (attempt >= attempts || (isJsonRecord(error) && error.name === "TimeoutError")) throw error;
			// Only connection failures and transient HTTP statuses merit a retry.
			if (state.received && !(error instanceof ApiError && RETRYABLE_STATUS.has(error.status))) throw error;
			// eslint-disable-next-line no-await-in-loop -- Back off before the next retry on this URL.
			await sleep(200 * 2 ** (attempt - 1));
		}
	}
}
/**
 * @param {string} url
 * @param {{ background?: boolean }} [options]
 */
function apiFetch(url, options = {}) {
	const pending = apiInflight.get(url);
	if (pending) return pending;
	/** @type {Promise<Reply>} */
	const p = fetchJson(url)
		.then(({ data, serverCache, noStore }) => {
			// Preserve the original caller's response without publishing it to newer readers.
			if (apiInflight.get(url) !== p) return data;
			if (noStore) {
				apiCache.delete(url);
				persistApiCache();
				if (options.background) emitApiCacheRefresh(url, "success");
				return data;
			}
			const serverStale = serverCache === SERVER_STALE_CACHE;
			const policy = apiCachePolicy(url);
			const ts = serverStale ? Date.now() - policy.freshMs : Date.now();
			setBoundedCacheEntry(apiCache, url, { data, ts });
			persistApiCache();
			if (serverStale) {
				if (!options.background) scheduleServerStaleFollowup(url);
				markFrontendTiming("stale-cache-served", { url, source: "server" });
				if (apiInflight.get(url) === p) emitApiCacheRefresh(url, "server-background");
			} else if (options.background) {
				markFrontendTiming("fresh-refresh-completed", {
					url,
					source: "background"
				});
				if (apiInflight.get(url) === p) emitApiCacheRefresh(url, "success");
			}
			return data;
		})
		.catch((error) => {
			if (
				apiInflight.get(url) === p &&
				error instanceof ApiError &&
				[404, 410, 401, 403].includes(error.status)
			) {
				apiCache.delete(url);
				persistApiCache();
			}
			if (options.background && apiInflight.get(url) === p) emitApiCacheRefresh(url, "error", error);
			throw error;
		})
		.finally(() => {
			if (apiInflight.get(url) === p) apiInflight.delete(url);
		});
	apiInflight.set(url, p);
	if (options.background) emitApiCacheRefresh(url, "start");
	return p;
}
/**
 * @param {string} path
 * @param {Record<string, string> | URLSearchParams} [params]
 */
export async function apiGet(path, params) {
	const qs = params ? `?${new URLSearchParams(params).toString()}` : "";
	const url = API_BASE + path + qs;
	loadPersistentApiCache();
	const hit = apiCache.get(url);
	if (hit) {
		const policy = apiCachePolicy(url);
		const age = Date.now() - hit.ts;
		if (age <= policy.freshMs + policy.staleIfErrorMs) {
			if (age >= policy.freshMs) {
				markFrontendTiming("stale-cache-served", {
					url,
					source: "browser",
					ageMs: Math.round(age)
				});
				runTask("cache-refresh", apiFetch(url, { background: true }), false);
			} else {
				retireShellReads((key) => key === url);
			}
			return hit.data;
		}
		apiCache.delete(url);
		persistApiCache();
	}
	return apiFetch(url);
}
/**
 * Report whether a read is already answerable from cache, without fetching.
 *
 * Lets a view tell a genuinely cold read from a warm one, so it can pay for a
 * local-first first paint only when there is nothing cached to serve.
 * @param {string} path
 * @param {Record<string, string> | URLSearchParams} [params]
 * @returns {boolean}
 */
export function apiCached(path, params) {
	const qs = params ? `?${new URLSearchParams(params).toString()}` : "";
	const url = API_BASE + path + qs;
	loadPersistentApiCache();
	const hit = apiCache.get(url);
	if (!hit) return false;
	const policy = apiCachePolicy(url);
	return Date.now() - hit.ts <= policy.freshMs + policy.staleIfErrorMs;
}
/**
 * A raw caller takes ownership at headers. Internal callers request the body
 * explicitly to retain the transport deadline while inspecting status/headers.
 * @overload
 * @param {string} url
 * @param {RequestInit} [init]
 * @returns {Promise<Response>}
 */
/**
 * @overload
 * @param {string} url
 * @param {RequestInit} init
 * @param {"text"} format
 * @param {(url: string) => Promise<Response>} [requester]
 * @returns {Promise<{response: Response, body: string}>}
 */
/**
 * @overload
 * @param {string} url
 * @param {RequestInit} init
 * @param {"json"} format
 * @returns {Promise<{response: Response, body: unknown}>}
 */
/**
 * @param {string} url
 * @param {RequestInit} [init]
 * @param {"json"|"text"} [format]
 * @param {(url: string) => Promise<Response>} [requester]
 */
export function apiGetResponse(url, init = {}, format, requester) {
	const options = { ...init, headers: { ...init.headers, Accept: "application/json" } };
	if (!format) return fetchRead(url, options);
	return requestWithDeadline(
		url,
		options,
		async (response, signal) => ({
			response,
			body: await readResponseBody(response, signal, format)
		}),
		false,
		requester && (() => requester(url))
	);
}
export function clearApiCache() {
	cancelApiPersistence();
	resetCaches("all");
}
onCacheReset((kind) => {
	backendGetCache.clear();
	backendGetInflight.clear();
	if (kind === "list" || kind === "tool") return;
	diskRevision = publicCacheRevision();
	discardApiState();
});
function discardApiState() {
	cancelApiPersistence();
	retireShellReads(() => true);
	toolGeneration++;
	for (const name of Object.keys(INDEX)) delete INDEX[name];
	apiCache.clear();
	apiInflight.clear();
	backendGetCache.clear();
	backendGetInflight.clear();
	for (const timer of apiServerStaleFollowups.values()) clearTimeout(timer);
	apiServerStaleFollowups.clear();
	apiCacheLoaded = false;
	// Dispatch is synchronous. Do not cancel new reads started by event listeners.
	const cancelling = [...activeRefreshes];
	for (const url of cancelling) emitApiCacheRefresh(url, "cancelled");
}
/** @param {string} toolName */
export function invalidateToolApiCache(toolName) {
	const name = cleanCacheId(toolName);
	if (!name) return 0;
	resetCaches("tool");
	toolGeneration++;
	delete INDEX[name];
	recentOwnerCacheDelete(name);
	return invalidateApiCacheWhere((url) => matchesToolCache(url, new Set([name])));
}
/** @param {string | number} listId */
export function invalidateListApiCache(listId) {
	const ident = cleanCacheId(listId);
	if (!ident) return 0;
	resetCaches("list");
	return invalidateApiCacheWhere((url) => matchesListCache(url, new Set([ident])));
}
function invalidateListCollectionApiCache() {
	resetCaches("list");
	return invalidateApiCacheWhere(
		(url) => apiPath(url) === LIST_COLLECTION_PATH || apiPath(url) === RECENT_COLLECTION_PATH
	);
}
/** @param {unknown} data */
function officialWriteSucceeded(data) {
	if (!isJsonRecord(data)) return false;
	if (data.syncStatus) return data.syncStatus === "official";
	if (data.result) return data.result === "official";
	return data.ok === true;
}
/**
 * @param {string} _method
 * @param {string} path
 * @param {unknown} body
 * @param {unknown} data
 */
export function invalidateApiCacheForOfficialWrite(_method, path, body, data) {
	if (!isJsonRecord(data) || !officialWriteSucceeded(data)) return 0;
	const parts = new URL(path, "https://toolhub-evolved.local").pathname
		.split("/")
		.filter(Boolean)
		.map((part) => decodeURIComponent(part));
	const apiKind = parts[0] === "v1" && (parts[1] === "write" || parts[1] === "toolhub") ? parts[2] : null;
	if (apiKind === "tools") {
		const toolName =
			cleanCacheId(parts[3]) || objectStringValue(data.toolhub, "name") || objectStringValue(body, "name");
		return toolName ? invalidateToolApiCache(toolName) : 0;
	}
	if (apiKind === "lists") {
		const listId =
			objectStringValue(data.local, "officialId", "official_list_id") ||
			objectStringValue(data.toolhub, "id") ||
			cleanCacheId(parts[3]);
		return listId ? invalidateListApiCache(listId) : invalidateListCollectionApiCache();
	}
	return 0;
}
/** @template T @typedef {(item:Record<string,unknown>)=>T} PageMapper */
/**
 * Page through a list endpoint, collecting results. Stops on error, missing
 * `next`, or an empty page.
 *
 * Page 1 tells us `count`, which is enough to know how many pages exist — so
 * the rest are fetched concurrently rather than one round trip at a time.
 * Walking `next` serially meant a multi-page crawl cost the sum of its pages;
 * on a cold cache that was seconds of upstream latency before anything
 * depending on it could render. Falls back to the serial `next` walk when the
 * endpoint does not report a usable count.
 *
 * @template T
 * @overload
 * @param {string} path
 * @param {Record<string,string>} params
 * @param {{pageSize?:number,maxPages?:number,requireComplete?:boolean} & ({map:PageMapper<T>}|{createMapper:()=>PageMapper<T>})} options
 * @returns {Promise<T[]>}
 */
/**
 * @overload
 * @param {string} path
 * @param {Record<string,string>} [params]
 * @param {{pageSize?:number,maxPages?:number,requireComplete?:boolean}} [options]
 * @returns {Promise<Record<string,unknown>[]>}
 */
/**
 * @param {string} path
 * @param {Record<string, string>} [params]
 * @template [T=Record<string,unknown>]
 * @param {{ pageSize?: number, maxPages?: number, requireComplete?: boolean, map?: PageMapper<T>, createMapper?: () => PageMapper<T> }} [options]
 *   `map` transforms each item. Use `createMapper` for state scoped to a single page.
 * @returns {Promise<Array<Record<string,unknown>|T>>}
 */
export async function paginate(
	path,
	params = {},
	{ pageSize = 100, maxPages = 10, requireComplete = false, map, createMapper } = {}
) {
	const generation = cacheRevision();
	const fetchPage = async (/** @type {number} */ page) => {
		const query = {
			...params,
			page_size: String(pageSize),
			page: String(page)
		};
		if (!requireComplete) return apiGet(path, query);
		const url = `${API_BASE + path}?${new URLSearchParams(query)}`;
		loadPersistentApiCache();
		const entry = apiCache.get(url);
		const data = entry && Date.now() - entry.ts < apiCachePolicy(url).freshMs ? entry.data : await apiFetch(url);
		const saved = apiCache.get(url);
		if (
			generation !== cacheRevision() ||
			!saved ||
			Date.now() - saved.ts >= apiCachePolicy(url).freshMs ||
			!Array.isArray(data.results)
		) {
			throw new Error("Missing fresh collection page");
		}
		return data;
	};
	/** @param {unknown[]} results @param {Array<Record<string,unknown>|T>} into */
	const collect = (results, into) => {
		if (generation !== cacheRevision()) throw new DOMException("Retired page", "AbortError");
		const transform = createMapper?.() ?? map;
		for (const r of results) if (isJsonRecord(r)) into.push(transform ? transform(r) : r);
	};

	// A partial list is useful for browsing but cannot replace a complete cached index.
	/** @param {unknown} error */
	function pageFailure(error) {
		if (requireComplete) throw error;
		reportFailure("page-read");
		return null;
	}
	/** @type {Array<Record<string,unknown>|T>} */
	const out = [];
	let first;
	try {
		first = await fetchPage(1);
	} catch (error) {
		pageFailure(error);
		return out;
	}
	if (requireComplete && first.next && maxPages <= 1) throw new Error("Collection exceeds page limit");
	const firstResults = first.results || [];
	if (
		requireComplete &&
		!first.next &&
		first.count !== undefined &&
		first.count !== null &&
		Number(first.count) !== firstResults.length
	) {
		throw new Error("Incomplete collection");
	}
	if (requireComplete && first.next && firstResults.length === 0) throw new Error("Empty collection page");
	collect(firstResults, out);
	if (!first.next || firstResults.length === 0) return out;

	const count = Number(first.count);
	if (Number.isFinite(count) && count > 0) {
		const lastPage = Math.min(maxPages, Math.ceil(count / pageSize));
		if (requireComplete && count > maxPages * pageSize) throw new Error("Collection exceeds page limit");
		const rest = [];
		for (let page = 2; page <= lastPage; page++) rest.push(page);
		const pages = await Promise.all(rest.map((page) => fetchPage(page).catch(pageFailure)));
		for (const data of pages) {
			if (
				requireComplete &&
				data &&
				data.count !== undefined &&
				data.count !== null &&
				Number(data.count) !== count
			) {
				throw new Error("Collection changed");
			}
			if (data) collect(data.results || [], out);
		}
		if (requireComplete && (out.length !== count || pages.at(-1)?.next || pages.length === 0)) {
			throw new Error("Incomplete collection");
		}
		return out;
	}

	// No usable count: walk `next` one page at a time, as before.
	for (let page = 2; page <= maxPages; page++) {
		let data;
		try {
			// eslint-disable-next-line no-await-in-loop -- The previous page alone indicates whether a next page exists.
			data = await fetchPage(page);
		} catch (error) {
			pageFailure(error);
			break;
		}
		const results = data.results || [];
		collect(results, out);
		if (requireComplete && data.next && (page === maxPages || results.length === 0)) {
			throw new Error("Collection exceeds page limit");
		}
		if (!data.next || results.length === 0) break;
	}
	return out;
}
/**
 * @param {string} name
 * @param {AbortSignal} [signal]
 * @returns {Promise<Tool | null>}
 */
export async function getTool(name, signal) {
	signal?.throwIfAborted();
	const generation = toolGeneration;
	const projectionPending = backendGetJson(`/v1/catalog/tools/${encodeURIComponent(name)}/projection/`, signal).catch(
		() => {
			if (!signal?.aborted) reportFailure("tool-projection");
			return null;
		}
	);
	const withProjection = async (/** @type {Record<string,unknown>} */ raw) => {
		const projection = await projectionPending;
		signal?.throwIfAborted();
		const normalize = generation === toolGeneration ? normalizeTool : readTool;
		if (!projection || !projection.record) return normalize(raw);
		return normalize({
			...raw,
			...projection.record,
			related_artifacts: raw.related_artifacts,
			_catalogProjection: projection,
			_cachedIconUrl:
				isJsonRecord(projection.asset) && typeof projection.asset.url === "string" ? projection.asset.url : null
		});
	};
	try {
		return withProjection(await observeRequest(apiGet(`/tools/${encodeURIComponent(name)}/`), signal));
	} catch (error) {
		signal?.throwIfAborted();
		// A real 404 means the tool is absent → null (caller shows "not found").
		// Any other failure (5xx, network, parse) is an outage, not an absence —
		// rethrow so the router's error boundary surfaces it instead of the page
		// claiming the tool doesn't exist.
		if (error instanceof ApiError && error.status === 404) {
			return generation === toolGeneration && signedIn() && isNewTool(name) ? newToolBase(name) : null;
		}
		const fallback = await cachedCanonicalTools(
			{
				names: [name],
				limit: 1
			},
			generation,
			signal
		).catch(() => {
			signal?.throwIfAborted();
			reportFailure("cached-tool");
			return [];
		});
		if (fallback[0]) {
			return withProjection({
				...(fallback[0].canonicalRecord || fallback[0]),
				related_artifacts: undefined
			});
		}
		throw error;
	}
}
/** @param {string[]} [names] */
export async function getToolsByName(names = []) {
	// One slot owns both the detail and its projection. Keep the input order
	// separate from the work queue so duplicate names share their reads.
	const generation = toolGeneration;
	const order = [...names];
	const queue = new Set(order).values();
	/** @type {Map<string, Tool>} */
	const found = new Map();
	/** @returns {Promise<void>} */
	async function worker() {
		// In-flight getTool already guards INDEX. Never start the rest of an
		// old batch under a new identity or cache generation.
		if (generation !== toolGeneration) return;
		const { done, value: name } = queue.next();
		if (done) return;
		const owner = new AbortController();
		try {
			const tool = await getTool(name, owner.signal);
			if (tool) found.set(name, tool);
		} catch {
			// A single outage leaves the rest of the batch usable.
			reportFailure("tool-read");
		} finally {
			// A 404 or failed fallback can leave a private projection pending.
			owner.abort();
		}
		return worker();
	}
	await Promise.all(Array.from({ length: 4 }, () => worker()));
	const emitted = new Set();
	const tools = [];
	for (const name of order) {
		const tool = found.get(name);
		if (!tool) continue;
		// Each slot used to have its own mutable normalized record.
		tools.push(emitted.has(name) ? structuredClone(tool) : tool);
		emitted.add(name);
	}
	return tools;
}
/**
 * Read structured canonical Toolhub records from Evolved's local database.
 * This is intentionally same-origin `/v1` data, not an upstream `/api` call.
 * Browsing withholds archived tools unless `includeArchived` says otherwise,
 * matching what `/search/tools/` does — this is the fallback the search and home
 * views use when that request fails, and a fallback with a wider population
 * would answer an outage with tools the live page never lists. Fetching by
 * `names` is unaffected: naming a row is asking for it on purpose. `statuses`
 * carries the rest of the Status group the same way; null means the caller
 * expressed no preference, which the API reads as every kind.
 * @param {{ names?: string[], q?: string, limit?: number, includeArchived?: boolean, statuses?: string[] | null }} [options]
 * @param {number} [generation]
 * @param {AbortSignal} [signal]
 * @returns {Promise<Tool[]>}
 */
export async function cachedCanonicalTools(options = {}, generation = toolGeneration, signal) {
	const params = new URLSearchParams();
	const names = (options.names || []).filter(Boolean);
	if (names.length > 0) params.set("names", names.join(","));
	if (options.q) params.set("q", options.q);
	if (options.includeArchived) params.set("include_archived", "1");
	// Sent only when it narrows something, and by the same rule the live search
	// uses: an absent `status` is every kind, and an empty one is none. The
	// fallback answers the reader's filters or it answers a different question.
	if (options.statuses) params.set("status", options.statuses.join(","));
	params.set("limit", String(options.limit || names.length || 24));
	const data = await backendGetJson(`/v1/canonical/tools/?${params.toString()}`, signal);
	signal?.throwIfAborted();
	const rows = isJsonArray(data?.results) ? data.results : [];
	const batch = toolBatch();
	return rows
		.map((row) => {
			if (!isJsonRecord(row) || !isJsonRecord(row.record)) return null;
			const tool = generation === toolGeneration ? batch.normalizeTool(row.record) : batch.readTool(row.record);
			tool.canonicalRecord = row.record;
			return tool;
		})
		.filter((tool) => tool !== null);
}
/* ===== Backend (/v1) transport — production server sync ====================
   The only other network calls in the app: same-origin requests to our own
   backend (session probe, overlay pull, write-through pushes, and official
   Toolhub writes performed server-side with the user's OAuth grant). Kept here
   so the "network only in api.js" architecture rule stays true. */
/** @param {unknown} error */
export function backendErrorBody(error) {
	return error instanceof BackendError ? error.body : null;
}
/**
 * @param {string} path
 * @param {AbortSignal} [signal]
 * @returns {Promise<Record<string,unknown>|null>} parsed JSON, or null on any non-2xx status
 */
export async function backendGetJson(path, signal) {
	signal?.throwIfAborted();
	const freshMs = backendGetFreshMs(path);
	let storable = false;
	if (freshMs > 0) {
		const cached = backendGetCache.get(path);
		if (cached && Date.now() >= cached.ts && Date.now() - cached.ts < freshMs) {
			retireShellReads((key) => key === path);
			return cached.data;
		}
		const inflight = backendGetInflight.get(path);
		if (inflight) return observeRequest(inflight, signal);
	}
	/** @type {Promise<Record<string,unknown>|null>} */
	const request = requestWithDeadline(
		path,
		{ headers: { Accept: "application/json" }, signal: freshMs > 0 ? undefined : signal },
		async (res, requestSignal) => {
			if (!res.ok) {
				discardResponseBody(res);
				return null;
			}
			storable = !/(?:^|[,\s])(?:no-store|private|no-cache|max-age=0)\b/i.test(
				responseHeader(res, "Cache-Control")
			);
			const value = await readResponseBody(res, requestSignal);
			if (value === null) return null;
			if (!isJsonRecord(value) || (path.startsWith("/v1/canonical/tools/") && !isJsonArray(value.results))) {
				throw new TypeError("Invalid collection response");
			}
			return value;
		}
	)
		.then((data) => {
			if (backendGetInflight.get(path) === request && storable && data !== null) {
				setBoundedCacheEntry(backendGetCache, path, { data, ts: Date.now() });
			}
			return data;
		})
		.finally(() => {
			if (backendGetInflight.get(path) === request) backendGetInflight.delete(path);
		});
	if (freshMs <= 0) return request;
	backendGetInflight.set(path, request);
	return observeRequest(request, signal);
}
/**
 * @param {string} method
 * @param {string} path
 * @param {unknown} body
 * @param {string} csrf
 * @returns {Promise<unknown>}
 */
export async function backendWriteJson(method, path, body, csrf) {
	return requestWithDeadline(
		path,
		{
			method,
			headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
			body: body === undefined ? undefined : JSON.stringify(body)
		},
		async (res, signal) => {
			if (res.status === 204) {
				discardResponseBody(res);
				return null;
			}
			const data = await readResponseBody(res, signal).catch((cause) => {
				if (res.ok) throw new Error("Unable to confirm the write response.", { cause });
				const error = new BackendError(res.status, path, null);
				error.cause = cause;
				throw error;
			});
			if (!res.ok) throw new BackendError(res.status, path, data);
			return data;
		},
		true
	);
}
/**
 * @param {string} path
 * @param {unknown} body
 * @param {string} csrf
 * @returns {Promise<boolean>} true only for a confirmed overlay write
 */
export async function backendPutJson(path, body, csrf) {
	try {
		const reply = await backendWriteJson("PUT", path, body, csrf);
		if (reply === null || (isJsonRecord(reply) && reply.ok === true)) return true;
		reportFailure("overlay-write", true);
		return false;
	} catch {
		// Keep the queued writes moving; this change remains local.
		reportFailure("overlay-write", true);
		return false;
	}
}

/** @param {string} path */
export function backendReadTime(path) {
	return backendGetCache.get(path)?.ts ?? Date.now();
}

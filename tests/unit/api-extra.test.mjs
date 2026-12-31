// SPDX-License-Identifier: GPL-3.0-or-later
import { BackendError } from "../../public_html/lib/core/backend-errors.js";
import assert from "node:assert/strict";
import { afterEach, beforeEach, test, vi } from "vitest";
import { installStorage } from "./_storage-setup.mjs";
import * as normalizer from "../../public_html/lib/core/tool-normalizer.js";
import * as api from "../../public_html/lib/core/api.js";
import { API_STORAGE_MAX_ENTRIES, apiCachePolicy } from "../../public_html/lib/core/api-cache-policy.js";
import { FRONTEND_TIMINGS, resetFrontendTimingsForTests } from "../../public_html/lib/core/diagnostics.js";
import * as session from "../../public_html/lib/core/session.js";
import { demoStore, DEMO_KEYS, recentOwnerCacheGet, recentOwnerCacheSet } from "../../public_html/lib/core/store.js";

let originalFetch;
beforeEach(() => {
	installStorage();
	api.clearApiCache();
	resetFrontendTimingsForTests();
	originalFetch = globalThis.fetch;
	session.applyExp(false);
	session.setServerUser(null);
});
afterEach(() => {
	globalThis.fetch = originalFetch;
	api.clearApiCache();
	resetFrontendTimingsForTests();
	session.applyExp(false);
	session.setServerUser(null);
});

const tick = () =>
	new Promise((r) => {
		setTimeout(r, 5);
	});

// ----------------------------------------------------------------- scalars
test("firstUrl treats empty string as no url", () => {
	assert.equal(normalizer.firstUrl(""), null);
	assert.equal(normalizer.firstUrl(0), null);
	assert.equal(normalizer.firstUrl("https://x.example"), "https://x.example");
	assert.equal(normalizer.firstUrl([{ url: "https://a.example" }]), "https://a.example");
	assert.equal(normalizer.firstUrl(["https://b.example"]), "https://b.example");
});

test("isNewTool reflects the demo new-tool overlay", () => {
	session.setServerUser("Ada Lovelace");
	demoStore.set(DEMO_KEYS.toolNew, { IN: { title: "t" } });
	assert.equal(api.isNewTool("IN"), true);
	assert.equal(api.isNewTool("nope"), false);
});

test("backendErrorMessage prefers actionable backend payload details", () => {
	assert.equal(
		api.backendErrorMessage(new BackendError(400, "/v1/x", { details: { message: "Bad URL" } })),
		"Bad URL"
	);
	assert.equal(api.backendErrorMessage(new BackendError(403, "/v1/x", { error: "Denied" })), "Denied");
	assert.equal(
		api.backendErrorMessage(new BackendError(500, "/v1/x", { details: { code: "upstream" } })),
		'{"code":"upstream"}'
	);
	assert.equal(api.backendErrorMessage(new BackendError(500, "/v1/x", null)), "{}");
	assert.equal(api.backendErrorMessage(new Error("Network down")), "Network down");
	assert.equal(api.backendErrorMessage("plain failure"), "plain failure");
	const backendError = new BackendError(422, "/v1/x", { field: "url" });
	assert.deepEqual(api.backendErrorBody(backendError), { field: "url" });
	assert.equal(api.backendErrorBody(new Error("not backend")), null);
});

test("backendErrorExplanation gives platform-independent next steps", () => {
	assert.match(
		api.backendErrorExplanation(new BackendError(401, "/v1/write/tools/", { reauth: true })),
		/authorization has expired.*Sign in again.*write access/i
	);
	assert.match(
		api.backendErrorExplanation(new BackendError(403, "/v1/write/tools/", { error: "bad CSRF token" })),
		/security session is stale.*Reload the page/i
	);
	assert.match(
		api.backendErrorExplanation(
			new BackendError(422, "/v1/write/tools/", {
				validationErrors: [
					{ field: "name", message: "This field is required" },
					{ field: "url", message: "Enter a valid URL" }
				]
			})
		),
		/name: This field is required; url: Enter a valid URL/i
	);
	assert.match(
		api.backendErrorExplanation({
			result: "local_fallback",
			status: 502,
			lastError: "official Toolhub is unavailable"
		}),
		/temporarily unavailable.*retry/i
	);
	assert.match(
		api.backendErrorExplanation(new TypeError("Failed to fetch")),
		/Could not reach Toolhub Evolved.*connection/i
	);
	assert.match(
		api.backendErrorExplanation(new Error("Toolhub OAuth grant is required")),
		/authorization has expired.*grant Toolhub write access/i
	);
});

test("backendWriteJson handles empty writes, invalid JSON bodies, and backend errors", async () => {
	const seen = [];
	let cancellations = 0;
	globalThis.fetch = async (url, opts) => {
		seen.push({ url: String(url), opts });
		return {
			ok: true,
			status: 204,
			body: { cancel: () => (cancellations += 1) },
			json: async () => ({ should: "not parse" })
		};
	};
	assert.equal(await api.backendWriteJson("DELETE", "/v1/empty/", undefined, "csrf"), null);
	assert.equal(seen[0].opts.body, undefined);
	assert.equal(seen[0].opts.headers["X-CSRF-Token"], "csrf");
	assert.equal(cancellations, 1);

	globalThis.fetch = async () => ({
		ok: true,
		status: 200,
		body: { cancel: () => (cancellations += 1) },
		json: async () => {
			throw new Error("not json");
		}
	});
	await assert.rejects(
		() => api.backendWriteJson("POST", "/v1/not-json/", { ok: true }, "csrf"),
		(error) => {
			assert.equal(error.cause.message, "not json");
			assert.doesNotMatch(error.message, /not json/);
			return true;
		}
	);
	assert.equal(cancellations, 2);

	globalThis.fetch = async () => ({
		ok: false,
		status: 400,
		body: { cancel: () => (cancellations += 1) },
		json: async () => ({ error: "Bad write" })
	});
	await assert.rejects(
		() => api.backendWriteJson("POST", "/v1/bad/", { name: "x" }, "csrf"),
		(error) => {
			assert.ok(error instanceof BackendError);
			assert.equal(error.status, 400);
			assert.deepEqual(error.body, { error: "Bad write" });
			return true;
		}
	);
	assert.equal(cancellations, 3);
});

test("backendGetJson dedupes public search and graph reads without caching private v1 reads", async () => {
	let calls = 0;
	globalThis.fetch = async (url) => {
		calls += 1;
		return { ok: true, json: async () => ({ url: String(url), calls }) };
	};

	const path = "/v1/search/tools/?q=cite";
	const [first, second] = await Promise.all([api.backendGetJson(path), api.backendGetJson(path)]);
	assert.equal(calls, 1);
	assert.equal(first.calls, 1);
	assert.equal(second.calls, 1);
	const cached = await api.backendGetJson(path);
	assert.equal(cached.calls, 1);
	assert.equal(calls, 1);

	const otherSearch = await api.backendGetJson("/v1/search/tools/?q=map");
	const graphPath = "/v1/graph/?limit=250&groupBy=similarity";
	const [graphFirst, graphSecond] = await Promise.all([api.backendGetJson(graphPath), api.backendGetJson(graphPath)]);
	const graphCached = await api.backendGetJson(graphPath);
	const privateFirst = await api.backendGetJson("/v1/user/export/");
	const privateSecond = await api.backendGetJson("/v1/user/export/");
	assert.equal(otherSearch.calls, 2);
	assert.equal(graphFirst.calls, 3);
	assert.equal(graphSecond.calls, 3);
	assert.equal(graphCached.calls, 3);
	assert.equal(privateFirst.calls, 4);
	assert.equal(privateSecond.calls, 5);
});

// ----------------------------------------------------------------- fetchJson retries
test("cachedCanonicalTools preserves search filters and normalizes only catalog records", async () => {
	const catalogRecord = { name: "citation finder", title: "Citation Finder", url: "https://example.test/" };
	const requests = [];
	globalThis.fetch = async (input) => {
		const url = new URL(String(input), "https://toolhub-evolved.test");
		assert.equal(url.pathname, "/v1/canonical/tools/");
		requests.push(Object.fromEntries(url.searchParams));
		return Response.json(
			requests.length === 1 ? { results: [null, { name: "missing-record" }, { record: catalogRecord }] } : null
		);
	};

	const result = await api.cachedCanonicalTools({
		names: ["citation finder", "", "archive"],
		q: "journal & news",
		includeArchived: true,
		statuses: ["active", "archived"],
		limit: 5
	});
	assert.equal(result.length, 1);
	assert.equal(result[0].name, "citation finder");
	assert.equal(result[0].title, "Citation Finder");
	assert.deepEqual(result[0].canonicalRecord, catalogRecord);

	assert.deepEqual(await api.cachedCanonicalTools({ names: ["citation finder", "archive"] }), []);
	assert.deepEqual(await api.cachedCanonicalTools({ statuses: [] }), []);
	assert.deepEqual(await api.cachedCanonicalTools(), []);
	assert.deepEqual(requests, [
		{
			names: "citation finder,archive",
			q: "journal & news",
			include_archived: "1",
			status: "active,archived",
			limit: "5"
		},
		{ names: "citation finder,archive", limit: "2" },
		{ status: "", limit: "24" },
		{ limit: "24" }
	]);
});

test("apiGet retries network errors with exact backoff and rethrows after the cap", async () => {
	const sleeps = [];
	const realSetTimeout = globalThis.setTimeout;
	vi.stubGlobal("setTimeout", (fn, ms) => {
		if (ms === api.READ_TIMEOUT_MS) return realSetTimeout(fn, ms);
		sleeps.push(ms);
		fn();
		return 0;
	});
	let calls = 0;
	globalThis.fetch = async () => {
		calls += 1;
		throw new Error("netfail");
	};
	try {
		await assert.rejects(api.apiGet("/net-retry/", { n: "1" }), /netfail/);
		assert.equal(calls, 3);
		assert.deepEqual(sleeps, [200, 400]);
	} finally {
		vi.unstubAllGlobals();
	}
});

test("apiGet retries 502/503/504 with exact backoff and rethrows API <status>", async () => {
	const sleeps = [];
	const realSetTimeout = globalThis.setTimeout;
	vi.stubGlobal("setTimeout", (fn, ms) => {
		if (ms === api.READ_TIMEOUT_MS) return realSetTimeout(fn, ms);
		sleeps.push(ms);
		fn();
		return 0;
	});
	let calls = 0;
	globalThis.fetch = async () => {
		calls += 1;
		return { ok: false, status: 503 };
	};
	try {
		await assert.rejects(api.apiGet("/status-retry/", { n: "1" }), /API 503/);
		assert.equal(calls, 3);
		assert.deepEqual(sleeps, [200, 400]);
	} finally {
		vi.unstubAllGlobals();
	}
});

test("failed API reads cancel response bodies instead of retaining connections", async () => {
	let cancellations = 0;
	globalThis.fetch = async () => ({
		ok: false,
		status: 503,
		body: {
			cancel() {
				cancellations += 1;
				return Promise.resolve();
			}
		}
	});

	await assert.rejects(() => api.apiGet("/discard-api-body/"), /API 503/);
	assert.equal(cancellations, 3, "each retry must release its failed response body");

	globalThis.fetch = async () => ({
		ok: false,
		status: 500,
		body: {
			cancel() {
				cancellations += 1;
				return Promise.resolve();
			}
		}
	});
	assert.equal(await api.backendGetJson("/discard-backend-body/"), null);
	assert.equal(cancellations, 4, "backend reads must release non-success responses too");
});

test("fetchJson sends the JSON Accept header to the proxied /api URL", async () => {
	let seenUrl, seenOpts;
	globalThis.fetch = async (url, opts) => {
		seenUrl = url;
		seenOpts = opts;
		return { ok: true, json: async () => ({ ok: 1 }) };
	};
	await api.apiGet("/hdr-probe/", { a: "b" });
	assert.equal(seenUrl, "/v1/catalog/hdr-probe/?a=b");
	assert.deepEqual(seenOpts.headers, { Accept: "application/json" });
	assert.ok(seenOpts.signal instanceof AbortSignal);

	// Without params there is no query string.
	await api.apiGet("/hdr-noparams/");
	assert.equal(seenUrl, "/v1/catalog/hdr-noparams/");
});

test("apiGetResponse exposes raw API responses with the JSON Accept header", async () => {
	let seenUrl, seenOpts;
	globalThis.fetch = async (url, opts) => {
		seenUrl = url;
		seenOpts = opts;
		return new Response('{"ok":true}', {
			status: 202,
			headers: { "content-type": "application/json", "x-toolhub-evolved-cache": "hit" }
		});
	};
	const raw = await api.apiGetResponse("/api/schema/");
	assert.equal(seenUrl, "/api/schema/");
	assert.deepEqual(seenOpts.headers, { Accept: "application/json" });
	assert.ok(seenOpts.signal instanceof AbortSignal);
	assert.equal(raw.status, 202);
	assert.equal(raw.headers.get("x-toolhub-evolved-cache"), "hit");
	assert.deepEqual(await raw.json(), { ok: true });
});

test("read timeout aborts a stalled API request without retrying", async () => {
	vi.useFakeTimers();
	let calls = 0;
	globalThis.fetch = (_url, opts) => {
		calls += 1;
		return new Promise((_resolve, reject) => {
			opts.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
				once: true
			});
		});
	};
	try {
		const pending = api.apiGet("/stalled/");
		const rejection = assert.rejects(pending, (error) => error?.name === "TimeoutError");
		await vi.advanceTimersByTimeAsync(api.READ_TIMEOUT_MS);
		await rejection;
		assert.equal(calls, 1);
	} finally {
		vi.useRealTimers();
	}
});

test("read timeout composes with caller cancellation", async () => {
	const caller = new AbortController();
	let receivedSignal;
	globalThis.fetch = (_url, opts) => {
		receivedSignal = opts.signal;
		return new Promise((_resolve, reject) => {
			opts.signal.addEventListener("abort", () => reject(opts.signal.reason), { once: true });
		});
	};
	const pending = api.apiGetResponse("/api/stalled/", { signal: caller.signal });
	caller.abort(new DOMException("Caller stopped", "AbortError"));
	await assert.rejects(pending, (error) => error?.name === "AbortError");
	assert.equal(receivedSignal.aborted, true);
});

test("fetchRead claims a preflight response once, leaving other preflights untouched", async () => {
	const url = "/api/tools/prefetched/";
	const response = new Response("warm");
	const other = Promise.resolve(new Response("other"));
	const started = new Map([
		[url, Promise.resolve(response)],
		["/api/other/", other]
	]);
	vi.stubGlobal("__preflight", started);
	globalThis.fetch = vi.fn(async () => new Response("network"));
	try {
		const cold = await api.fetchRead("/api/no-preflight/");
		assert.equal(await cold.text(), "network");
		assert.equal(await api.fetchRead(url), response);
		assert.deepEqual([...started], [["/api/other/", other]]);
		const repeated = await api.fetchRead(url);
		assert.equal(await repeated.text(), "network");
		assert.deepEqual(
			globalThis.fetch.mock.calls.map(([input]) => input),
			["/api/no-preflight/", url]
		);
	} finally {
		vi.unstubAllGlobals();
	}
});

test("fetchRead times out a preflight and cancels its body if it arrives late", async () => {
	const url = "/api/tools/stalled-preflight/";
	const { promise, resolve } = Promise.withResolvers();
	vi.stubGlobal("__preflight", new Map([[url, promise]]));
	globalThis.fetch = vi.fn();
	vi.useFakeTimers();
	try {
		const request = api.fetchRead(url);
		const rejection = assert.rejects(request, { name: "TimeoutError", message: "Read timed out" });
		await vi.advanceTimersByTimeAsync(api.READ_TIMEOUT_MS);
		await rejection;
		const cancel = vi.fn(() => Promise.reject(new Error("stream already closed")));
		resolve({ body: { cancel } });
		await Promise.resolve();
		assert.equal(cancel.mock.calls.length, 1);
		assert.equal(globalThis.fetch.mock.calls.length, 0);
	} finally {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	}
});

// ----------------------------------------------------------------- SWR cache
test("apiCachePolicy classifies endpoint volatility", () => {
	// Long windows on purpose: the shared cache evicts on Toolhub's recent-change
	// feed, so a short window adds revalidations without adding freshness. These
	// mirror backend/api_cache.py — tests/proxy/test_app.py fails if they drift.
	const day = 86400000;
	assert.deepEqual(apiCachePolicy("/api/recent/"), { freshMs: 5 * 60000, staleIfErrorMs: day });
	assert.deepEqual(apiCachePolicy("/api/search/tools/?q=wiki"), { freshMs: 30 * 60000, staleIfErrorMs: day });
	assert.deepEqual(apiCachePolicy("/api/tools/citoid/"), { freshMs: 6 * 3600000, staleIfErrorMs: day });
	assert.deepEqual(apiCachePolicy("/api/lists/123/"), { freshMs: 6 * 3600000, staleIfErrorMs: day });
	assert.deepEqual(apiCachePolicy("/api/schema/"), { freshMs: day, staleIfErrorMs: day });
});

test("apiGet caches, serves fresh hits without refetching, and revalidates stale entries", async () => {
	let now = 5_000_000;
	const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
	let calls = 0;
	const payloads = [{ v: "a" }, { v: "b" }];
	globalThis.fetch = async () => {
		const body = payloads[Math.min(calls, payloads.length - 1)];
		calls += 1;
		return { ok: true, json: async () => body };
	};
	try {
		const url = "/swr-1/";
		const d1 = await api.apiGet(url);
		assert.equal(d1.v, "a");
		assert.equal(calls, 1);

		// fresh hit: no refetch
		const d2 = await api.apiGet(url);
		assert.equal(d2.v, "a");
		assert.equal(calls, 1);

		// advance exactly the TTL => stale; returns stale value immediately and
		// kicks off a background revalidate that replaces the cache.
		now += apiCachePolicy("/api/swr-1/").freshMs;
		const d3 = await api.apiGet(url);
		assert.equal(d3.v, "a");
		await tick();
		assert.equal(calls, 2); // revalidate fetched
		const d4 = await api.apiGet(url);
		assert.equal(d4.v, "b"); // cache updated (inflight was cleared in finally)
	} finally {
		nowSpy.mockRestore();
	}
});

test("apiGet serves persisted public GET cache after hard refresh and refreshes in the background", async () => {
	let now = 7_000_000;
	const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
	let calls = 0;
	const events = [];
	const onRefresh = (e) => events.push(e.detail.state);
	globalThis.fetch = async () => {
		calls += 1;
		const body = calls === 1 ? { v: "old" } : { v: "new" };
		return { ok: true, json: async () => body };
	};
	document.addEventListener("toolhub:api-cache-refresh", onRefresh);
	try {
		const first = await api.apiGet("/recent/");
		assert.equal(first.v, "old");
		// The storage write is debounced to idle; flush it so the reimport below
		// genuinely reads a persisted cache, as a hard refresh would.
		api.flushApiCache();
		assert.ok(localStorage.getItem("toolhub-api-cache:v1"));

		now += apiCachePolicy("/api/recent/").freshMs;
		const hardRefreshApi = await import("../../public_html/lib/core/api.js?hard-refresh-test");
		const stale = await hardRefreshApi.apiGet("/recent/");
		assert.equal(stale.v, "old");
		assert.equal(events[0], "start");

		await tick();
		assert.ok(events.includes("success"));
		assert.ok(
			FRONTEND_TIMINGS.some((entry) => entry.name === "stale-cache-served" && entry.detail.source === "browser")
		);
		assert.ok(
			FRONTEND_TIMINGS.some(
				(entry) => entry.name === "fresh-refresh-completed" && entry.detail.url === "/v1/catalog/recent/"
			)
		);
		const refreshed = await hardRefreshApi.apiGet("/recent/");
		assert.equal(refreshed.v, "new");
		assert.equal(calls, 2);
	} finally {
		document.removeEventListener("toolhub:api-cache-refresh", onRefresh);
		nowSpy.mockRestore();
	}
});

test("apiGet does not persist responses carrying review-bound snapshot references", async () => {
	let calls = 0;
	globalThis.fetch = async () =>
		new Response(JSON.stringify({ revision: ++calls }), {
			headers: { "Cache-Control": "no-store" }
		});
	const path = "/tools/linked/";
	const first = await api.apiGet(path);
	assert.equal(first.revision, 1);
	assert.equal(api.apiCached(path), false);
	const second = await api.apiGet(path);
	assert.equal(second.revision, 2);
});

test("apiGet treats server-stale cache as visible data and follows up for fresh data", async () => {
	vi.useFakeTimers();
	const events = [];
	const onRefresh = (e) => events.push(e.detail.state);
	let calls = 0;
	globalThis.fetch = async () => {
		calls += 1;
		const serverStale = calls === 1;
		return {
			ok: true,
			headers: { get: (name) => (name === "X-Toolhub-Evolved-Cache" && serverStale ? "stale" : "hit") },
			json: async () => ({ v: serverStale ? "old" : "new" })
		};
	};
	document.addEventListener("toolhub:api-cache-refresh", onRefresh);
	try {
		const first = await api.apiGet("/server-stale/");
		assert.equal(first.v, "old");
		assert.deepEqual(events, ["server-background"]);
		assert.ok(
			FRONTEND_TIMINGS.some((entry) => entry.name === "first-api-response" && entry.detail.cache === "stale")
		);
		assert.ok(
			FRONTEND_TIMINGS.some((entry) => entry.name === "stale-cache-served" && entry.detail.source === "server")
		);

		await vi.advanceTimersByTimeAsync(1200);
		assert.deepEqual(events, ["server-background", "start", "success"]);
		assert.equal(calls, 2);
		assert.ok(
			FRONTEND_TIMINGS.some(
				(entry) => entry.name === "fresh-refresh-completed" && entry.detail.url === "/v1/catalog/server-stale/"
			)
		);

		const refreshed = await api.apiGet("/server-stale/");
		assert.equal(refreshed.v, "new");
		assert.equal(calls, 2);
	} finally {
		document.removeEventListener("toolhub:api-cache-refresh", onRefresh);
		vi.useRealTimers();
	}
});

test("server-stale followups are bounded with the process-local caches", async () => {
	vi.useFakeTimers();
	let calls = 0;
	globalThis.fetch = async () => {
		calls += 1;
		return {
			ok: true,
			headers: { get: () => "stale" },
			json: async () => ({ calls })
		};
	};
	try {
		for (let i = 0; i < API_STORAGE_MAX_ENTRIES + 1; i += 1) {
			await api.apiGet(`/server-stale-bound-${i}/`);
		}
		await vi.advanceTimersByTimeAsync(1200);
		// The oldest scheduled followup was evicted when the extra URL arrived.
		assert.equal(calls, API_STORAGE_MAX_ENTRIES + 1 + API_STORAGE_MAX_ENTRIES);
	} finally {
		vi.useRealTimers();
	}
});

test("apiGet discards cached data beyond the stale-if-error window", async () => {
	let now = 8_000_000;
	const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
	let calls = 0;
	globalThis.fetch = async () => {
		calls += 1;
		return { ok: true, json: async () => ({ calls }) };
	};
	try {
		const path = "/tools/cached-detail/";
		const first = await api.apiGet(path);
		assert.equal(first.calls, 1);

		const policy = apiCachePolicy("/api/tools/cached-detail/");
		now += policy.freshMs + policy.staleIfErrorMs + 1;
		const refreshed = await api.apiGet(path);
		assert.equal(refreshed.calls, 2);
		assert.equal(calls, 2);
	} finally {
		nowSpy.mockRestore();
	}
});

test("apiCached recognizes a persisted query through the end of its usable lifetime without requesting it", async () => {
	const clock = vi.spyOn(Date, "now").mockReturnValue(50_000_000);
	const request = vi.fn(async () => Response.json({ records: [] }));
	globalThis.fetch = request;
	const path = "/search/tools/";
	const params = { q: "cite new" };
	const url = "/v1/catalog/search/tools/?q=cite+new";
	try {
		// Import the fresh instance before seeding storage. Its first read is lazy,
		// and no idle write can run between the flush and the synchronous probe.
		const reloaded = await import("../../public_html/lib/core/api.js?cache-probe-test");
		assert.equal(api.apiCached(path, params), false);
		await api.apiGet(path, params);
		api.flushApiCache();
		assert.equal(reloaded.apiCached(path, params), true);
		assert.equal(reloaded.apiCached(path), false);
		assert.equal(reloaded.apiCached(path, { q: "other" }), false);

		const policy = apiCachePolicy(url);
		const usableUntil = Date.now() + policy.freshMs + policy.staleIfErrorMs;
		clock.mockReturnValue(usableUntil);
		assert.equal(reloaded.apiCached(path, params), true);
		clock.mockReturnValue(usableUntil + 1);
		assert.equal(reloaded.apiCached(path, params), false);
		assert.deepEqual(
			request.mock.calls.map(([input]) => input),
			[url]
		);
	} finally {
		clock.mockRestore();
	}
});

test("apiFetch dedupes concurrent requests for the same url", async () => {
	let calls = 0;
	globalThis.fetch = async () => {
		calls += 1;
		return { ok: true, json: async () => ({ v: "x" }) };
	};
	const url = "/dedupe-1/";
	const [a, b] = await Promise.all([api.apiGet(url), api.apiGet(url)]);
	assert.equal(a.v, "x");
	assert.equal(b.v, "x");
	assert.equal(calls, 1);
});

test("persisted API cache stays inside a total storage budget, newest first", async () => {
	// One ~120k-char payload per URL: enough of them to blow past any origin
	// quota if only the per-entry cap applied.
	const big = { rows: Array.from({ length: 3000 }, (_, i) => `row-${i}-${"x".repeat(30)}`) };
	globalThis.fetch = async () => ({ ok: true, json: async () => big });
	// Distinct timestamps, so "newest first" is an observable ordering rather
	// than whatever order a stable sort happened to preserve.
	let now = 9_000_000;
	const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
	try {
		for (let i = 0; i < 40; i += 1) {
			now += 1;
			await api.apiGet(`/budget-${i}/`);
		}
		api.flushApiCache();

		const raw = localStorage.getItem("toolhub-api-cache:v1");
		const stored = JSON.parse(raw);
		assert.ok(raw.length <= 1200000, `payload ${raw.length} chars exceeds the budget`);
		assert.ok(stored.entries.length > 0, "budget must still admit the newest entries");
		assert.ok(stored.entries.length < 40, "budget must drop the oldest entries");
		assert.equal(stored.entries[0][0], "/v1/catalog/budget-39/");
	} finally {
		nowSpy.mockRestore();
	}
});

test("process-local API caches evict old query keys", async () => {
	let calls = 0;
	globalThis.fetch = async () => {
		calls += 1;
		return { ok: true, json: async () => ({ calls }) };
	};

	for (let i = 0; i < API_STORAGE_MAX_ENTRIES + 1; i += 1) {
		await api.apiGet("/search/tools/", { q: `memory-bound-${i}` });
	}
	assert.equal(calls, API_STORAGE_MAX_ENTRIES + 1);

	// The first query fell out of the FIFO cache and must fetch again.
	await api.apiGet("/search/tools/", { q: "memory-bound-0" });
	assert.equal(calls, API_STORAGE_MAX_ENTRIES + 2);
});

test("clearApiCache evicts cached GET data", async () => {
	let calls = 0;
	globalThis.fetch = async () => {
		calls += 1;
		return { ok: true, json: async () => ({ calls }) };
	};
	const first = await api.apiGet("/cache-clear/");
	const cached = await api.apiGet("/cache-clear/");
	// The storage write is debounced to idle; flush it to observe the result.
	api.flushApiCache();
	assert.ok(localStorage.getItem("toolhub-api-cache:v1"));
	api.clearApiCache();
	assert.equal(localStorage.getItem("toolhub-api-cache:v1"), null);
	const refreshed = await api.apiGet("/cache-clear/");
	assert.equal(first.calls, 1);
	assert.equal(cached.calls, 1);
	assert.equal(refreshed.calls, 2);
	api.flushApiCache();
	assert.ok(localStorage.getItem("toolhub-api-cache:v1"));
});

test("targeted tool invalidation evicts detail, revisions, recent, and aggregate API cache entries", async () => {
	const calls = [];
	globalThis.fetch = async (url) => {
		calls.push(String(url));
		return { ok: true, json: async () => ({ seq: calls.length, url: String(url) }) };
	};
	const detail = await api.apiGet("/tools/my-tool/");
	const revisions = await api.apiGet("/tools/my-tool/revisions/", { page_size: "20" });
	const search = await api.apiGet("/search/tools/", { q: "my-tool" });
	const home = await api.apiGet("/ui/home/");
	const recent = await api.apiGet("/recent/", { page_size: "100" });
	const other = await api.apiGet("/tools/other-tool/");

	assert.equal(api.invalidateToolApiCache("my-tool"), 5);
	assert.notEqual(await api.apiGet("/tools/my-tool/"), detail);
	assert.notEqual(await api.apiGet("/tools/my-tool/revisions/", { page_size: "20" }), revisions);
	assert.notEqual(await api.apiGet("/search/tools/", { q: "my-tool" }), search);
	assert.notEqual(await api.apiGet("/ui/home/"), home);
	assert.notEqual(await api.apiGet("/recent/", { page_size: "100" }), recent);
	assert.equal(await api.apiGet("/tools/other-tool/"), other);
	assert.equal(calls.length, 11);
});

test("targeted list invalidation evicts list detail, list collection, and recent cache entries", async () => {
	const calls = [];
	globalThis.fetch = async (url) => {
		calls.push(String(url));
		return { ok: true, json: async () => ({ seq: calls.length, url: String(url) }) };
	};
	const detail = await api.apiGet("/lists/77/");
	const collection = await api.apiGet("/lists/", { page: "1" });
	const recent = await api.apiGet("/recent/");
	const other = await api.apiGet("/lists/88/");

	assert.equal(api.invalidateListApiCache(77), 3);
	assert.notEqual(await api.apiGet("/lists/77/"), detail);
	assert.notEqual(await api.apiGet("/lists/", { page: "1" }), collection);
	assert.notEqual(await api.apiGet("/recent/"), recent);
	assert.equal(await api.apiGet("/lists/88/"), other);
	assert.equal(calls.length, 7);
});

test("official write invalidation only runs for official successes", async () => {
	const calls = [];
	globalThis.fetch = async (url) => {
		calls.push(String(url));
		return { ok: true, json: async () => ({ seq: calls.length, url: String(url) }) };
	};
	const tool = await api.apiGet("/tools/official-tool/");
	recentOwnerCacheSet("official-tool", "Old Owner");
	assert.equal(
		api.invalidateApiCacheForOfficialWrite(
			"PUT",
			"/v1/write/tools/official-tool/",
			{},
			{ syncStatus: "local_fallback" }
		),
		0
	);
	assert.equal(await api.apiGet("/tools/official-tool/"), tool);
	assert.equal(recentOwnerCacheGet("official-tool"), "Old Owner");
	assert.equal(
		api.invalidateApiCacheForOfficialWrite(
			"POST",
			"/v1/write/tools/",
			{ name: "official-tool" },
			{ result: "official" }
		),
		1
	);
	assert.notEqual(await api.apiGet("/tools/official-tool/"), tool);
	assert.equal(recentOwnerCacheGet("official-tool"), undefined);
});

// ----------------------------------------------------------------- paginate
function pageFetch(pages) {
	// pages: map of page-number -> { results, next }
	return async (url) => {
		const m = /[&?]page=(\d+)/.exec(String(url));
		const page = m ? m[1] : "1";
		const body = pages[page] || { results: [], next: null };
		return { ok: true, json: async () => body };
	};
}

test("paginate walks pages, maps items, and sends page_size/page params", async () => {
	const seen = [];
	globalThis.fetch = async (url) => {
		seen.push(String(url));
		const m = /[&?]page=(\d+)/.exec(String(url));
		const page = m ? m[1] : "1";
		const body =
			page === "1"
				? { results: [{ name: "a" }, { name: "b" }], next: "?page=2" }
				: { results: [{ name: "c" }], next: null };
		return { ok: true, json: async () => body };
	};
	const out = await api.paginate("/pg-walk/", { q: "x" }, { pageSize: 25, map: (r) => r.name });
	assert.deepEqual(out, ["a", "b", "c"]);
	assert.ok(seen[0].includes("page_size=25"));
	assert.ok(seen[0].includes("page=1"));
	assert.ok(seen[0].includes("q=x"));
	assert.ok(seen[1].includes("page=2"));
});

test("paginate stops at maxPages even when next persists", async () => {
	let calls = 0;
	globalThis.fetch = async () => {
		calls += 1;
		return { ok: true, json: async () => ({ results: [{ name: "x" }], next: "?page=next" }) };
	};
	const out = await api.paginate("/pg-max/", {}, { maxPages: 3, map: (r) => r.name });
	assert.deepEqual(out, ["x", "x", "x"]);
	assert.equal(calls, 3);
});

test("paginate stops on an empty results page and never reaches later pages", async () => {
	globalThis.fetch = pageFetch({
		1: { results: [{ name: "a" }], next: "?page=2" },
		2: { results: [], next: "?page=3" },
		3: { results: [{ name: "c" }], next: null }
	});
	const out = await api.paginate("/pg-empty/", {}, { map: (r) => r.name });
	assert.deepEqual(out, ["a"]);
});

test("paginate stops when next is missing and tolerates a missing results field", async () => {
	globalThis.fetch = pageFetch({ 1: { results: [{ name: "a" }] } }); // no next
	assert.deepEqual(await api.paginate("/pg-nonext/", {}, { map: (r) => r.name }), ["a"]);

	globalThis.fetch = pageFetch({ 1: { next: null } }); // no results field
	assert.deepEqual(await api.paginate("/pg-noresults/", {}), []);
});

test("paginate breaks (returns what it has) when a page request errors", async () => {
	globalThis.fetch = async (url) => {
		if (/page=2/.test(String(url))) throw new Error("boom");
		return { ok: true, json: async () => ({ results: [{ name: "a" }], next: "?page=2" }) };
	};
	assert.deepEqual(await api.paginate("/pg-err/", {}, { map: (r) => r.name }), ["a"]);
});

// ----------------------------------------------------------------- normalizeTool / authors
test("normalizeTool reads a creation date from either spelling the catalog uses", () => {
	// Toolhub publishes `created_date`; the wiki lanes' toolinfo records use the
	// same key, and a record already normalized once carries `created`.
	assert.equal(
		normalizer.normalizeTool({ name: "a", created_date: "2019-03-04T11:00:00Z" }).created,
		"2019-03-04T11:00:00Z"
	);
	assert.equal(
		normalizer.normalizeTool({ name: "b", created: "2007-03-11T12:00:00Z" }).created,
		"2007-03-11T12:00:00Z"
	);
	assert.equal(
		normalizer.normalizeTool({ name: "c", created_date: "2019-03-04T11:00:00Z", created: "1999-01-01T00:00:00Z" })
			.created,
		"2019-03-04T11:00:00Z"
	);
});

test("normalizeTool fills compact defaults for a minimal record", () => {
	const o = normalizer.normalizeTool({ name: "min" });
	assert.equal(o.name, "min");
	assert.equal(o.title, "min");
	assert.equal(o.description, "");
	assert.equal(o.url, "");
	assert.equal(o.icon, null);
	assert.equal(o.maintainer, "Unknown");
	assert.equal(o.origin, "crawler");
	assert.equal(o.deprecated, false);
	assert.equal(o.experimental, false);
	assert.equal(o.modified, null);
	assert.equal(o.created, null);
	for (const f of [
		"keywords",
		"authors",
		"authorObjs",
		"technologyUsed",
		"audiences",
		"tasks",
		"forWikis",
		"uiLanguages",
		"sponsor"
	]) {
		assert.deepEqual(o[f], [], `${f} should default to []`);
	}
	// firstUrl([]) === null for the doc/feedback fields (their pick fallback is []).
	assert.equal(o.userDocs, null);
	assert.equal(o.devDocs, null);
	assert.equal(o.feedback, null);
	assert.deepEqual(o.status, { level: "green", label: "Healthy" });
});

test("normalizeTool normalizes a single (non-array) author", () => {
	const str = normalizer.normalizeTool({ name: "solo", author: "Solo Dev" });
	assert.deepEqual(str.authorObjs, [{ name: "Solo Dev", url: null, wikiUsername: null, developerUsername: null }]);
	const obj = normalizer.normalizeTool({ name: "solo2", author: { name: "Obj Dev", url: "https://o.example" } });
	assert.deepEqual(obj.authorObjs, [
		{ name: "Obj Dev", url: "https://o.example", wikiUsername: null, developerUsername: null }
	]);
});

test("normalizeTool normalizes a heterogeneous author array via normalizeAuthorObj", () => {
	const o = normalizer.normalizeTool({
		name: "auth",
		author: [
			"Ada",
			{ name: "Bob", url: "https://bob.example", wiki_username: "BobW", developer_username: "bobd" },
			{ name: "Cleo" },
			{ url: "https://nameless.example" }, // no name => dropped
			"", // empty string => dropped
			null // => dropped
		]
	});
	assert.deepEqual(o.authors, ["Ada", "Bob", "Cleo"]);
	assert.equal(o.authorObjs.length, 3);
	assert.deepEqual(o.authorObjs[0], { name: "Ada", url: null, wikiUsername: null, developerUsername: null });
	assert.deepEqual(o.authorObjs[1], {
		name: "Bob",
		url: "https://bob.example",
		wikiUsername: "BobW",
		developerUsername: "bobd"
	});
	assert.deepEqual(o.authorObjs[2], { name: "Cleo", url: null, wikiUsername: null, developerUsername: null });
	assert.equal(o.maintainer, "Ada");
});

// ----------------------------------------------------------------- overlays
test("applyToolOverlay merges edits, then annotations, and recomputes status", () => {
	session.setServerUser("Ada Lovelace");
	demoStore.set(DEMO_KEYS.toolEdits, { T: { description: "edited", deprecated: true } });
	demoStore.set(DEMO_KEYS.toolAnnos, { T2: { subtitle: "anno" } });

	const edited = normalizer.applyToolOverlay({ name: "T", description: "x", deprecated: false });
	assert.equal(edited.description, "edited");
	assert.equal(edited.deprecated, true);
	assert.equal(edited.edited, true);
	assert.deepEqual(edited.status, { level: "red", label: "Deprecated" });

	const annotated = normalizer.applyToolOverlay({ name: "T2", subtitle: "x" });
	assert.equal(annotated.subtitle, "anno");
	assert.equal(annotated.annotated, true);

	const untouched = normalizer.applyToolOverlay({ name: "none", deprecated: true });
	assert.equal(untouched.edited, undefined);
	assert.equal(untouched.annotated, undefined);
	assert.equal(untouched.status, undefined); // neither edit nor anno => status not set
});

test("applyToolOverlay cannot replace canonical Toolhub identity fields", () => {
	session.setServerUser("Ada Lovelace");
	demoStore.set(DEMO_KEYS.toolEdits, {
		Live: { name: "local-shadow", origin: "api", description: "edited", deprecated: false }
	});
	const out = normalizer.applyToolOverlay({
		name: "Live",
		origin: "crawler",
		description: "official",
		deprecated: true
	});
	assert.equal(out.name, "Live");
	assert.equal(out.origin, "crawler");
	assert.equal(out.description, "edited");
	assert.equal(out.deprecated, false);
});

test("newToolBase builds a compact record with defaults or null for unknown names", () => {
	// rec omits keywords so the default [] is used (and asserted).
	session.setServerUser("Ada Lovelace");
	demoStore.set(DEMO_KEYS.toolNew, { NT: { title: "New", description: "d", url: "u" } });
	const o = normalizer.newToolBase("NT");
	assert.equal(o.name, "NT");
	assert.equal(o.title, "New");
	assert.equal(o.maintainer, "Ada Lovelace");
	assert.equal(o.deprecated, false);
	assert.equal(o.experimental, false);
	assert.equal(o.origin, "api");
	assert.equal(typeof o.weeklyViews, "number");
	assert.deepEqual(o.status, { level: "green", label: "Healthy" });
	for (const f of ["keywords", "authors", "audiences", "tasks", "forWikis", "uiLanguages", "technologyUsed"]) {
		assert.deepEqual(o[f], [], `${f} should default to []`);
	}
	// a rec value overrides the default.
	demoStore.set(DEMO_KEYS.toolNew, { NT2: { title: "New2", description: "d", url: "u", keywords: ["k"] } });
	assert.deepEqual(normalizer.newToolBase("NT2").keywords, ["k"]);
	assert.equal(normalizer.newToolBase("absent"), null);
});

test("newToolBase keeps multi-skill metadata available to the tool page", () => {
	session.setServerUser("Ada Lovelace");
	demoStore.set(DEMO_KEYS.toolNew, {
		SK: {
			title: "Skills",
			toolType: "skills",
			skills: [
				{ name: "lookup", projects: ["enwiki"] },
				{ name: "summarize", projects: ["wikidatawiki"] }
			]
		}
	});

	const skillTool = normalizer.newToolBase("SK");

	assert.deepEqual(skillTool.skillMetadata, [
		{ name: "lookup", projects: ["enwiki"] },
		{ name: "summarize", projects: ["wikidatawiki"] }
	]);
	assert.deepEqual(skillTool.catalogMetadata.skills, skillTool.skillMetadata);
});

test("normalizeTool applies the overlay even if legacy feature mode is disabled", () => {
	session.setServerUser("Ada Lovelace");
	demoStore.set(DEMO_KEYS.toolEdits, { OV: { description: "overlaid" } });
	session.applyExp(false);
	const compatOff = normalizer.normalizeTool({ name: "OV", description: "orig" });
	assert.equal(compatOff.edited, true);
	assert.equal(compatOff.description, "overlaid");
	session.applyExp(true);
	const on = normalizer.normalizeTool({ name: "OV", description: "orig" });
	assert.equal(on.edited, true);
	assert.equal(on.description, "overlaid");
	session.applyExp(false);
});

// ----------------------------------------------------------------- getTool / getToolsByName
test("getTool returns the tool on success and null only on a true 404", async () => {
	let seenUrl;
	globalThis.fetch = async (url) => {
		seenUrl = url;
		if (/\/tools\/Gone\//.test(String(url))) return { ok: false, status: 404 };
		return { ok: true, json: async () => ({ name: "Good", title: "Good Tool" }) };
	};
	const good = await api.getTool("Good");
	assert.equal(good.name, "Good");
	assert.equal(good.title, "Good Tool");
	assert.equal(seenUrl, "/v1/catalog/tools/Good/");

	// A genuine 404 means the tool is absent → null (caller renders "not found").
	assert.equal(await api.getTool("Gone"), null);
});

test("getTool propagates a non-404 outage instead of masking it as not-found", async () => {
	// 500 is non-retryable, so it throws immediately (no backoff) as an ApiError.
	globalThis.fetch = async () => ({ ok: false, status: 500 });
	await assert.rejects(() => api.getTool("Flaky"), /API 500 /);
	// the error carries the status so callers can branch on it
	const err = await api.getTool("Flaky").then(
		() => null,
		(e) => e
	);
	assert.ok(err instanceof api.ApiError);
	assert.equal(err.name, "ApiError");
	assert.equal(err.status, 500);
});

test("getTool prefers live Toolhub data over signed-in local newToolBase", async () => {
	session.applyExp(true);
	session.setServerUser("Ada Lovelace");
	demoStore.set(DEMO_KEYS.toolNew, { NewOne: { title: "N", description: "d", url: "u" } });
	let calls = 0;
	globalThis.fetch = async () => {
		calls += 1;
		return { ok: true, json: async () => ({ name: "NewOne", title: "Official NewOne" }) };
	};
	const nt = await api.getTool("NewOne");
	assert.equal(nt.name, "NewOne");
	assert.equal(nt.title, "Official NewOne");
	assert.equal(nt.origin, "crawler");
	// One official record read plus one same-origin Evolved projection read.
	assert.equal(calls, 2);
	session.applyExp(false);
	session.setServerUser(null);
});

test("getTool uses signed-in local newToolBase only after upstream 404", async () => {
	session.applyExp(true);
	session.setServerUser("Ada Lovelace");
	demoStore.set(DEMO_KEYS.toolNew, { LocalOnly: { title: "Local", description: "d", url: "u" } });
	globalThis.fetch = async () => ({ ok: false, status: 404 });
	const nt = await api.getTool("LocalOnly");
	assert.equal(nt.name, "LocalOnly");
	assert.equal(nt.title, "Local");
	assert.equal(nt.origin, "api");
	session.applyExp(false);
	session.setServerUser(null);
});

test("getTool ignores newToolBase when not signed in (uses the live API path)", async () => {
	session.setServerUser("Ada Lovelace");
	demoStore.set(DEMO_KEYS.toolNew, { NewishOnly: { title: "t", description: "d", url: "u" } });
	session.setServerUser(null);
	globalThis.fetch = async () => ({ ok: true, json: async () => ({ name: "NewishOnly" }) });
	const t = await api.getTool("NewishOnly");
	// apiGet path => normalizeTool default origin "crawler"; newToolBase would give "api".
	assert.equal(t.origin, "crawler");
});

test("getToolsByName resolves each name and filters out failures", async () => {
	globalThis.fetch = async (url) => {
		// 500 is non-retryable → getTool("B") throws an ApiError instantly; the
		// batch must swallow that one and keep A and C.
		if (/\/tools\/B\//.test(String(url))) return { ok: false, status: 500 };
		const m = /\/tools\/([^/]+)\//.exec(String(url));
		const name = m ? decodeURIComponent(m[1]) : "?";
		return { ok: true, json: async () => ({ name }) };
	};
	const out = await api.getToolsByName(["A", "B", "C"]);
	assert.deepEqual(
		out.map((t) => t.name),
		["A", "C"]
	);
	assert.deepEqual(await api.getToolsByName([]), []);
	// undefined uses the `names || []` fallback => empty (a non-empty fallback would fetch).
	assert.deepEqual(await api.getToolsByName(undefined), []);
});

test("getToolsByName overlaps four names, refills a free slot and restores duplicate order", async () => {
	const names = ["A", "B", "A", "C", "D", "E"];
	const inputs = [...names];
	const fifth = Promise.withResolvers();
	const gates = new Map([...new Set(names)].map((name) => [name, Promise.withResolvers()]));
	const started = [];
	const artifact = { name: "Skill", evolved: { artifact_id: "approved" } };
	globalThis.fetch = async (url) => {
		const name = url.split("/")[4];
		started.push(url);
		if (name === "E") fifth.resolve();
		await gates.get(name).promise;
		return Response.json(
			url.endsWith("/projection/")
				? { record: { title: `Projected ${name}` }, asset: { url: "/icon" } }
				: { name, title: "Raw", related_artifacts: [artifact] }
		);
	};
	const pending = api.getToolsByName(inputs);
	inputs.reverse();
	assert.equal(started.length, 8);
	assert.equal(
		started.some((url) => url.includes("/E/")),
		false
	);
	gates.get("D").resolve();
	await fifth.promise;
	assert.equal(started.length, 10);
	assert.equal(new Set(started).size, 10);
	for (const name of ["E", "C", "B", "A"]) gates.get(name).resolve();
	const tools = await pending;
	assert.deepEqual(
		tools.map((tool) => tool.name),
		names
	);
	assert.deepEqual(
		tools.map((tool) => tool.title),
		names.map((name) => `Projected ${name}`)
	);
	assert.equal(tools[0].cachedIconUrl, "/icon");
	assert.deepEqual(tools[0].relatedArtifacts, [artifact]);
	assert.deepEqual(tools[0], tools[2]);
	assert.notEqual(tools[0], tools[2]);
});

test("getToolsByName cancels unused projections before reusing a slot and keeps local 404s", async () => {
	session.applyExp(true);
	session.setServerUser("Ada Lovelace");
	demoStore.set(DEMO_KEYS.toolNew, { Local: { title: "Local title" } });
	let active = 0;
	let peak = 0;
	const projections = [];
	const details = [];
	globalThis.fetch = async (url, { signal }) => {
		if (!url.endsWith("/projection/")) {
			details.push(signal);
			return new Response(null, { status: 404 });
		}
		projections.push(signal);
		active++;
		peak = Math.max(peak, active);
		return new Promise((resolve, reject) => {
			signal.addEventListener(
				"abort",
				() => {
					active--;
					reject(signal.reason);
				},
				{ once: true }
			);
		});
	};
	const shared = assert.rejects(api.apiGet("/tools/gone/"), { status: 404 });
	const tools = await api.getToolsByName(["gone", "Local", "B", "C", "D", "E"]);
	await shared;
	assert.deepEqual(
		tools.map((tool) => tool.title),
		["Local title"]
	);
	assert.equal(peak, 4);
	assert.equal(projections.length, 6);
	assert.equal(active, 0);
	assert.ok(projections.every((signal) => signal.aborted));
	assert.equal(details.length, 6);
	assert.ok(details.every((signal) => !signal.aborted));
	assert.deepEqual(await api.getToolsByName(["missing", "missing"]), []);
});

test("getToolsByName still projects canonical fallback rows and skips unrecoverable names", async () => {
	const fallback = [];
	globalThis.fetch = async (url) => {
		if (url.endsWith("/projection/")) return Response.json({ record: { title: "Projected" } });
		if (url.startsWith("/v1/canonical/")) {
			const name = new URL(url, "https://example.test").searchParams.get("names");
			fallback.push(name);
			return Response.json({ results: name === "saved" ? [{ record: { name } }] : [] });
		}
		return new Response(null, { status: 500 });
	};
	const tools = await api.getToolsByName(["failed", "saved", "failed"]);
	assert.deepEqual(
		tools.map((tool) => [tool.name, tool.title]),
		[["saved", "Projected"]]
	);
	assert.deepEqual(fallback.sort(), ["failed", "saved"]);
});

test("an invalidated batch never starts queued names in the new generation", async () => {
	const release = Promise.withResolvers();
	const calls = [];
	globalThis.fetch = async (url) => {
		calls.push(url);
		await release.promise;
		return Response.json(url.endsWith("/projection/") ? {} : { name: url.split("/")[4] });
	};
	const pending = api.getToolsByName(["A", "B", "C", "D", "E", "F"]);
	api.clearApiCache();
	release.resolve();
	await pending;
	assert.equal(calls.length, 8);
	assert.deepEqual(Object.keys(api.INDEX), []);
});

test("home sections share an early fallback, with live records authoritative when the cache responds last", async () => {
	const { homeSections } = await import("../../public_html/lib/core/home-data.js");
	const live = Promise.withResolvers();
	const fallback = Promise.withResolvers();
	const started = Promise.withResolvers();
	const cacheUrls = [];
	globalThis.fetch = async (url) => {
		if (url.includes("/canonical/")) {
			cacheUrls.push(url);
			started.resolve();
			return fallback.promise;
		}
		if (url.includes("page_size=5")) return live.promise;
		return new Response(null, { status: 500 });
	};
	const pending = homeSections(new URLSearchParams("q=term"));
	await started.promise;
	live.resolve(Response.json({ results: [{ name: "A", title: "Live" }] }));
	await tick();
	fallback.resolve(Response.json({ results: [{ record: { name: "A", title: "Cached" } }] }));
	const sections = await pending;
	assert.equal(sections.failures, 2);
	assert.deepEqual(cacheUrls, ["/v1/canonical/tools/?limit=24"]);
	assert.equal(sections.fallbackTools[0].title, "Cached");
	assert.equal(sections.recentTools[0].title, "Live");
	assert.equal(api.INDEX.A.title, "Live");
});

test("home sections skip a healthy fallback and handle one failing unfiltered cache read", async () => {
	const { homeSections } = await import("../../public_html/lib/core/home-data.js");
	globalThis.fetch = vi.fn(async () => Response.json({ results: [] }));
	const healthy = await homeSections(new URLSearchParams());
	assert.equal(healthy.failures, 0);
	assert.equal(fetch.mock.calls.length, 2);
	api.clearApiCache();
	globalThis.fetch = vi.fn(async (url) =>
		url.includes("/canonical/") ? Response.json({ invalid: true }) : new Response(null, { status: 500 })
	);
	const outage = await homeSections(new URLSearchParams());
	assert.equal(outage.failures, 2);
	assert.deepEqual(outage.fallbackTools, []);
	assert.equal(fetch.mock.calls.length, 3);
	assert.equal(fetch.mock.calls[2][0], "/v1/canonical/tools/?limit=18");
});

// ----------------------------------------------------------------- normalizeList
test("normalizeList normalizes embedded tools and applies defaults", () => {
	const list = api.normalizeList({ id: "L", tools: [{ name: "a" }, { name: "b" }] });
	assert.equal(list.id, "L");
	assert.equal(list.title, "Untitled list");
	assert.equal(list.description, "");
	assert.equal(list.toolCount, 2);
	assert.equal(list.featured, false);
	assert.equal(list.tools[0].name, "a");

	const featured = api.normalizeList({ id: "L2", title: "T", description: "D", featured: true });
	assert.equal(featured.title, "T");
	assert.equal(featured.toolCount, 0);
	assert.equal(featured.featured, true);
});

test("paginate fetches pages 2..N concurrently when the endpoint reports a count", async () => {
	// Each page after the first stays open long enough to overlap. A serial walk
	// could never have more than one request in flight at a time.
	let inFlight = 0;
	let peak = 0;
	globalThis.fetch = async (url) => {
		const page = Number(/[&?]page=(\d+)/.exec(String(url))?.[1] || 1);
		inFlight += 1;
		peak = Math.max(peak, inFlight);
		if (page > 1) await new Promise((resolve) => setTimeout(resolve, 20));
		inFlight -= 1;
		return {
			ok: true,
			json: async () => ({ count: 10, results: [{ name: `p${page}` }], next: page < 5 ? "?next" : null })
		};
	};
	const out = await api.paginate("/pg-parallel/", {}, { pageSize: 2, map: (r) => r.name });

	assert.deepEqual(out, ["p1", "p2", "p3", "p4", "p5"]);
	assert.equal(peak, 4, `expected pages 2-5 concurrently, peak in-flight was ${peak}`);
});

test("paginate keeps the serial next-walk when no usable count is reported", async () => {
	const order = [];
	globalThis.fetch = async (url) => {
		const page = Number(/[&?]page=(\d+)/.exec(String(url))?.[1] || 1);
		order.push(page);
		return { ok: true, json: async () => ({ results: [{ name: `p${page}` }], next: page < 3 ? "?next" : null }) };
	};
	assert.deepEqual(await api.paginate("/pg-nocount/", {}, { map: (r) => r.name }), ["p1", "p2", "p3"]);
	assert.deepEqual(order, [1, 2, 3]);
});

test("paginate keeps earlier pages when one of the concurrent pages fails", async () => {
	globalThis.fetch = async (url) => {
		const page = Number(/[&?]page=(\d+)/.exec(String(url))?.[1] || 1);
		if (page === 2) throw new Error("boom");
		return { ok: true, json: async () => ({ count: 6, results: [{ name: `p${page}` }], next: "?next" }) };
	};
	// Page 2 is dropped; page 3 still contributes rather than being cut off by it.
	assert.deepEqual(await api.paginate("/pg-partial/", {}, { pageSize: 2, map: (r) => r.name }), ["p1", "p3"]);
	await assert.rejects(() => api.paginate("/pg-strict/", {}, { pageSize: 2, requireComplete: true }));
});

test("malformed collection responses never enter the read caches", async () => {
	for (const [read, path] of [
		[api.apiGet, "/tools/"],
		[api.backendGetJson, "/v1/canonical/tools/"]
	]) {
		const responses = [
			{ results: "oops" },
			{ results: path === "/tools/" ? [null] : null },
			{ results: [{ name: "good" }] }
		];
		globalThis.fetch = async () => Response.json(responses.shift());
		await assert.rejects(read(path), /Invalid collection/);
		await assert.rejects(read(path), /Invalid collection/);
		assert.deepEqual(await read(path), { results: [{ name: "good" }] });
	}
});

test("backend error body and message preserve non-object JSON", () => {
	const body = ["try later"];
	const error = new BackendError(502, "/v1/example/", body);
	assert.equal(api.backendErrorMessage(error), JSON.stringify(body));
	assert.equal(api.backendErrorBody(error), body);
});

test("overlays cannot replace typed data with malformed values or inject inherited fields", () => {
	session.setServerUser("Ada Lovelace");
	demoStore.set(DEMO_KEYS.toolEdits, {
		draft: {
			description: "edited",
			keywords: "bad",
			experimental: "false",
			viewerOwned: "yes",
			validationErrors: {}
		}
	});
	const result = normalizer.normalizeTool({ name: "draft", keywords: ["ok"] });
	assert.equal(result.description, "edited");
	assert.deepEqual(result.keywords, ["ok"]);
	assert.equal(result.experimental, false);
	assert.equal(result.editViewerOwned, undefined);
	assert.equal(result.editValidationErrors, undefined);
	assert.equal(normalizer.newToolBase("toString"), null);
	const local = normalizer.toolBatch().localToolBase("local", {
		title: "Draft",
		origin: "crawler",
		authors: ["Ada"],
		keywords: false,
		viewerOwned: true
	});
	assert.deepEqual(local.keywords, []);
	assert.equal(local.viewerOwned, true);
	assert.equal(local.origin, "crawler");
	assert.deepEqual(local.authors, ["Ada"]);
	assert.deepEqual(local.authorObjs, []);
	assert.equal(local.description, "");
});

test("local and catalog tools preserve structured and optional metadata", () => {
	const sponsor = [{ name: "Team", url: "https://team.example" }];
	const replacedBy = { title: "Next" };
	const authors = [{ name: "Owner", url: null, wikiUsername: "Owner", developerUsername: null }];
	const viewer = { id: "42", displayName: "Ada", slug: "ada" };
	const person = {
		...viewer,
		identifiers: [{ namespace: "wiki_username", value: "Ada" }],
		relationships: [{ type: "author", evidence: [{ observedName: "Ada" }] }]
	};
	const list = api.normalizeList({
		id: 42,
		tools: [
			{ name: "catalog", sponsor, replaced_by: replacedBy, accountPerson: viewer, relationshipPeople: [person] }
		]
	});
	assert.equal(list.id, 42);
	assert.deepEqual(list.tools[0].sponsor, sponsor);
	assert.deepEqual(list.tools[0].replacedBy, replacedBy);
	assert.deepEqual(list.tools[0].accountPerson, viewer);
	assert.deepEqual(list.tools[0].relationshipPeople, [person]);
	const rec = {
		title: "Local tool",
		description: "Description",
		license: null,
		repository: "https://git.example",
		deprecated: true,
		sponsor,
		replacedBy,
		authorObjs: authors,
		userDocsUrls: [{ url: "https://docs.example" }],
		toolhubCode: "ok",
		toolhubStatus: 200,
		toolhubResponse: { id: 123 },
		officialId: 123,
		reviewStatus: "open",
		viewerOwned: false
	};
	const local = normalizer.toolBatch().localToolBase("local-structured", rec);
	for (const [key, value] of Object.entries(rec)) assert.deepEqual(local[key], value, key);
	assert.equal(local.status.level, "red");
});

test("normalizeTool narrows mixed toolinfo, preserves valid records and guards the index", () => {
	const artifact = { name: "Skill", evolved: { artifact_id: "approved" }, description: "Original" };
	const tool = normalizer.normalizeTool({
		name: "mixed",
		title: { en: 42 },
		deprecated: "false",
		keywords: ["valid", null, {}],
		user_docs_url: [{ url: 42 }, { url: "https://docs.example", language: "en" }],
		author: [{ name: 5 }, { name: "Ada", url: true }],
		related_artifacts: [{}, null, artifact],
		accountRelationships: [null, { type: "author" }, { type: "maintainer", isVerified: "false" }],
		relationshipPeople: [{ id: "bad", relationships: "oops" }]
	});
	assert.equal(tool.title, "mixed");
	assert.equal(tool.deprecated, false);
	assert.deepEqual(tool.keywords, ["valid"]);
	assert.equal(tool.userDocs, "https://docs.example");
	assert.deepEqual(tool.authors, ["Ada"]);
	assert.equal(tool.authorObjs[0].url, null);
	assert.deepEqual(tool.relatedArtifacts, [artifact]);
	assert.deepEqual(tool.accountRelationships, [{ type: "author" }]);
	assert.deepEqual(tool.relationshipPeople, []);
	assert.throws(() => normalizer.normalizeTool({ name: 42 }), TypeError);
	assert.equal(api.INDEX["42"], undefined);
	assert.deepEqual(
		api.normalizeList({ id: "L", tools: [null, {}, { name: "t" }] }).tools.map((item) => item.name),
		["t"]
	);
});

test("cache invalidation reads only valid own identifiers", async () => {
	const { objectStringValue } = await import("../../public_html/lib/core/api-cache-policy.js");
	assert.equal(objectStringValue({ officialId: {}, id: 42 }, "officialId", "id"), "42");
	assert.equal(objectStringValue(Object.create({ id: 42 }), "id"), null);
	assert.equal(objectStringValue({ id: false }, "id"), null);
	assert.equal(objectStringValue({ name: " Ada " }, "name"), "Ada");
});

test("overlay failure stays local, reports only a label and does not break the next write", async () => {
	const failures = [];
	const onFailure = (event) => failures.push(event.detail);
	window.addEventListener("toolhub:operation-failed", onFailure);
	try {
		globalThis.fetch = async () => {
			throw new Error("private response");
		};
		assert.equal(await api.backendPutJson("/v1/overlay/private", {}, "secret"), false);
		globalThis.fetch = async () => ({ status: 204, ok: true });
		assert.equal(await api.backendPutJson("/v1/overlay/private", {}, "secret"), true);
		assert.deepEqual(failures, [{ operation: "overlay-write", visible: true }]);
	} finally {
		window.removeEventListener("toolhub:operation-failed", onFailure);
	}
});

test("unavailable optional owner reads are deferred and do not become known-ownerless", async () => {
	const { lookupRecentOwners } = await import("../../public_html/lib/core/recent-data.js");
	globalThis.fetch = async () => ({ ok: false, status: 503 });
	assert.deepEqual(await lookupRecentOwners(["tool"]), [{ name: "tool", owner: "", deferred: true }]);
});

test("malformed error body preserves the HTTP status", async () => {
	globalThis.fetch = async () => ({
		ok: false,
		status: 502,
		json: async () => {
			throw new Error("proxy page");
		}
	});
	await assert.rejects(
		() => api.backendWriteJson("POST", "/v1/bad/", {}, "csrf"),
		(error) => error instanceof BackendError && error.status === 502 && error.body === null
	);
});

test("failed recent feed reports the outage without blaming the list replica", async () => {
	const { recentChanges } = await import("../../public_html/lib/core/recent-data.js");
	const failures = [];
	const onFailure = (event) => failures.push(event.detail);
	window.addEventListener("toolhub:operation-failed", onFailure);
	try {
		globalThis.fetch = async () => ({ ok: false, status: 403 });
		const data = await recentChanges();
		assert.deepEqual(data.changes, []);
		assert.equal(data.listActivityAvailable, true);
		assert.deepEqual(failures, [{ operation: "recent-changes", visible: true }]);
	} finally {
		window.removeEventListener("toolhub:operation-failed", onFailure);
	}
});

for (const kind of ["public", "backend"]) {
	test(`invalidated ${kind} reads cannot seed or displace their replacement`, async () => {
		const old = Promise.withResolvers();
		const fresh = Promise.withResolvers();
		const fetcher = vi.fn().mockReturnValueOnce(old.promise).mockReturnValue(fresh.promise);
		globalThis.fetch = fetcher;
		const read = () => (kind === "public" ? api.apiGet("/tools/current/") : api.backendGetJson("/v1/home/"));
		const first = read();
		if (kind === "public") api.invalidateToolApiCache("current");
		else api.clearApiCache();
		const second = read();
		old.resolve(Response.json({ version: 1 }));
		const settled0 = await first;
		assert.equal(settled0.version, 1);
		const joined = read();
		fresh.resolve(Response.json({ version: 2 }));
		const settled1 = await joined;
		assert.equal(settled1.version, 2);
		const settled2 = await second;
		assert.equal(settled2.version, 2);
		const settled3 = await read();
		assert.equal(settled3.version, 2);
		assert.equal(fetcher.mock.calls.length, 2);
	});
}

test("late tool projections cannot restore invalidated index records", async () => {
	const old = Promise.withResolvers();
	globalThis.fetch = vi
		.fn()
		.mockReturnValueOnce(old.promise)
		.mockResolvedValueOnce(Response.json({ name: "race", title: "old" }))
		.mockResolvedValueOnce(Response.json({}))
		.mockResolvedValueOnce(Response.json({ name: "race", title: "new" }));
	const first = api.getTool("race");
	api.invalidateToolApiCache("race");
	await api.getTool("race");
	old.resolve(Response.json({ record: { title: "obsolete" } }));
	await first;
	assert.equal(api.INDEX.race.title, "new");
	api.clearApiCache();
	assert.equal(api.INDEX.race, undefined);
});

test("invalidation cancels queued stale followups, even from a refresh listener", async () => {
	vi.useFakeTimers();
	const events = [];
	const handler = (event) => {
		events.push(event.detail.state);
		api.invalidateToolApiCache("race");
	};
	document.addEventListener("toolhub:api-cache-refresh", handler);
	try {
		const fetcher = vi.fn(async () =>
			Response.json({ name: "race" }, { headers: { "X-Toolhub-Evolved-Cache": "stale" } })
		);
		globalThis.fetch = fetcher;
		await api.apiGet("/tools/race/");
		await vi.advanceTimersByTimeAsync(1500);
		assert.equal(fetcher.mock.calls.length, 1);
		assert.deepEqual(events, ["server-background"]);
	} finally {
		document.removeEventListener("toolhub:api-cache-refresh", handler);
		vi.useRealTimers();
	}
});

test("an invalidated background refresh cannot emit a completion event or erase newer data", async () => {
	vi.useFakeTimers();
	const events = [];
	const handler = (event) => events.push(event.detail.state);
	document.addEventListener("toolhub:api-cache-refresh", handler);
	try {
		const old = Promise.withResolvers();
		globalThis.fetch = vi
			.fn()
			.mockResolvedValueOnce(Response.json({ v: 1 }))
			.mockReturnValueOnce(old.promise)
			.mockResolvedValueOnce(Response.json({ v: 2 }));
		await api.apiGet("/tools/race/");
		vi.setSystemTime(Date.now() + 7 * 3600 * 1000);
		await api.apiGet("/tools/race/");
		api.invalidateToolApiCache("race");
		await api.apiGet("/tools/race/");
		old.resolve(Response.json({ v: 0 }, { headers: { "Cache-Control": "no-store" } }));
		await vi.advanceTimersByTimeAsync(1);
		assert.deepEqual(events, ["start", "cancelled"]);
		const settled4 = await api.apiGet("/tools/race/");
		assert.equal(settled4.v, 2);
	} finally {
		document.removeEventListener("toolhub:api-cache-refresh", handler);
		vi.useRealTimers();
	}
});

function partialResponse(cancel) {
	return new Response(
		new ReadableStream({
			start(controller) {
				controller.enqueue(new TextEncoder().encode('{"ok":'));
			},
			cancel
		})
	);
}

for (const source of ["catalog", "backend", "preflight"]) {
	test(`${source} partial bodies time out, release their stream and permit a new shared read`, async () => {
		vi.useFakeTimers();
		const cancel = vi.fn();
		const url = "/v1/catalog/recent/?page_size=30";
		const partial = partialResponse(cancel);
		const read = () =>
			source === "backend" ? api.backendGetJson("/v1/home/") : api.apiGet("/recent/", { page_size: "30" });
		const fetcher = vi.fn(async () => Response.json({ ok: true }));
		globalThis.fetch = fetcher;
		if (source === "preflight") vi.stubGlobal("__preflight", new Map([[url, Promise.resolve(partial)]]));
		else fetcher.mockResolvedValueOnce(partial);
		try {
			const both = [read(), read()].map((request) => assert.rejects(request, { name: "TimeoutError" }));
			await vi.advanceTimersByTimeAsync(api.READ_TIMEOUT_MS - 1);
			assert.equal(partial.body.locked, true);
			await vi.advanceTimersByTimeAsync(1);
			await Promise.all(both);
			assert.equal(cancel.mock.calls.length, 1);
			assert.equal(partial.body.locked, false);
			assert.equal(vi.getTimerCount(), 0);
			assert.deepEqual(await read(), { ok: true });
			assert.equal(fetcher.mock.calls.length, source === "preflight" ? 1 : 2);
		} finally {
			api.clearApiCache();
			vi.unstubAllGlobals();
			vi.useRealTimers();
		}
	});
}

test("a stalled refresh reports failure and frees its slot for the next revalidation", async () => {
	vi.useFakeTimers();
	const events = [];
	const handler = (event) => events.push(event.detail.state);
	document.addEventListener("toolhub:api-cache-refresh", handler);
	try {
		globalThis.fetch = vi
			.fn()
			.mockResolvedValueOnce(Response.json({ version: 1 }))
			.mockResolvedValueOnce(partialResponse(vi.fn()))
			.mockResolvedValueOnce(Response.json({ version: 2 }));
		const read = () => api.apiGet("/recent/");
		await read();
		vi.setSystemTime(Date.now() + 6 * 60_000);
		assert.deepEqual(await read(), { version: 1 });
		await vi.advanceTimersByTimeAsync(api.READ_TIMEOUT_MS);
		assert.deepEqual(events, ["start", "error"]);
		await read();
		await vi.advanceTimersByTimeAsync(1);
		assert.deepEqual(events, ["start", "error", "start", "success"]);
		assert.deepEqual(await read(), { version: 2 });
	} finally {
		document.removeEventListener("toolhub:api-cache-refresh", handler);
		api.clearApiCache();
		vi.useRealTimers();
	}
});

test("aborting a subscriber preserves the shared backend read and rejects pre-aborted requests", async () => {
	const caller = new AbortController();
	const path = "/v1/home/";
	const pending = Promise.withResolvers();
	globalThis.fetch = vi.fn(() => pending.promise);
	const first = api.backendGetJson(path, caller.signal);
	const second = api.backendGetJson(path);
	caller.abort();
	await assert.rejects(first, { name: "AbortError" });
	assert.equal(fetch.mock.calls[0][1].signal.aborted, false);
	pending.resolve(Response.json({ ok: true }));
	assert.deepEqual(await second, { ok: true });
	await assert.rejects(api.backendGetJson("/v1/user/", caller.signal), { name: "AbortError" });
	assert.equal(fetch.mock.calls.length, 1);
});

test("aborting a private body or tool projection stops work without starting a fallback", async () => {
	const { wikiRoster } = await import("../../public_html/lib/core/user-script-directory.js");
	for (const read of [
		wikiRoster,
		(signal) => api.backendGetJson("/v1/user/", signal),
		(signal) => api.getTool("observer", signal)
	]) {
		const caller = new AbortController();
		const cancel = vi.fn();
		const partial = partialResponse(cancel);
		globalThis.fetch = vi
			.fn()
			.mockResolvedValueOnce(partial)
			.mockResolvedValueOnce(Response.json({ name: "observer" }));
		const request = read(caller.signal);
		await tick();
		assert.ok(partial.body.locked);
		caller.abort();
		await assert.rejects(request, { name: "AbortError" });
		assert.equal(cancel.mock.calls.length, 1);
		assert.ok(fetch.mock.calls[0][1].signal.aborted);
		assert.ok(!fetch.mock.calls.some(([url]) => url.includes("/canonical/")));
		assert.equal(api.INDEX.observer, undefined);
	}
});

for (const phase of ["headers", "body"]) {
	test(`writing stops at the deadline during ${phase} without replay or asserting failure upstream`, async () => {
		vi.useFakeTimers();
		const cancel = vi.fn();
		const pending = Promise.withResolvers();
		globalThis.fetch = vi.fn(() =>
			phase === "headers" ? pending.promise : Promise.resolve(partialResponse(cancel))
		);
		try {
			const request = api.backendWriteJson("POST", "/v1/write/lists/", { title: "draft" }, "secret");
			const rejection = assert.rejects(request, (error) => {
				assert.equal(error.name, "TimeoutError");
				assert.match(api.backendErrorExplanation(error), /unconfirmed/);
				assert.doesNotMatch(api.backendErrorExplanation(error), /no official change/i);
				return true;
			});
			await vi.advanceTimersByTimeAsync(api.WRITE_TIMEOUT_MS);
			await rejection;
			assert.equal(fetch.mock.calls.length, 1);
			assert.ok(fetch.mock.calls[0][1].signal.aborted);
			assert.equal(vi.getTimerCount(), 0);
			if (phase === "headers") {
				pending.resolve(partialResponse(cancel));
				await Promise.resolve();
			}
			assert.equal(cancel.mock.calls.length, 1);
		} finally {
			vi.useRealTimers();
		}
	});
}

test("consumed, malformed and locked responses do not report false response-close failures", async () => {
	const failures = [];
	const handler = (event) => failures.push(event.detail.operation);
	window.addEventListener("toolhub:operation-failed", handler);
	try {
		const locked = new Response("owned elsewhere", { status: 500 });
		const reader = locked.body.getReader();
		globalThis.fetch = vi
			.fn()
			.mockResolvedValueOnce(Response.json({ ok: true }))
			.mockResolvedValueOnce(new Response("{"))
			.mockResolvedValueOnce(new Response("{"))
			.mockResolvedValueOnce(locked)
			.mockResolvedValueOnce({ ok: false, body: { cancel: () => Promise.reject(new Error("broken")) } });
		const write = () => api.backendWriteJson("POST", "/v1/write/tools/", {}, "csrf");
		assert.deepEqual(await write(), { ok: true });
		await assert.rejects(write(), /Unable to confirm/);
		await assert.rejects(api.apiGet("/malformed/"), SyntaxError);
		await api.backendGetJson("/v1/locked/");
		reader.releaseLock();
		assert.deepEqual(failures, []);
		await api.backendGetJson("/v1/unread/");
		assert.deepEqual(failures, ["response-close"]);
	} finally {
		window.removeEventListener("toolhub:operation-failed", handler);
	}
});

test("targeted invalidation drops unused preflights, preserves other claims and propagates claimed errors", async () => {
	const recent = "/v1/catalog/recent/?page_size=30";
	const late = Promise.withResolvers();
	const error = new Error("offline");
	const other = "/v1/workers/";
	const started = new Map([
		[recent, late.promise],
		[
			other,
			Promise.resolve().then(() => {
				throw error;
			})
		]
	]);
	vi.stubGlobal("__preflight", started);
	const cancel = vi.fn();
	try {
		api.invalidateToolApiCache("changed");
		assert.deepEqual([...started.keys()], [other]);
		late.resolve(partialResponse(cancel));
		await assert.rejects(api.backendGetJson(other), error);
		assert.equal(cancel.mock.calls.length, 1);
	} finally {
		vi.unstubAllGlobals();
	}
});

for (const idle of [true, false]) {
	test(`flush and clear retire ${idle ? "idle" : "timeout"} writes without displacing later work`, async () => {
		vi.useFakeTimers();
		const callbacks = [];
		const cancel = vi.fn();
		const writes = vi.spyOn(localStorage, "setItem");
		vi.stubGlobal("requestIdleCallback", idle ? (callback) => callbacks.push(callback) : undefined);
		vi.stubGlobal("cancelIdleCallback", cancel);
		globalThis.fetch = async () => Response.json({ ok: true });
		try {
			await api.apiGet("/first/");
			api.flushApiCache();
			assert.equal(vi.getTimerCount(), 0);
			assert.equal(writes.mock.calls.length, 1);
			await api.apiGet("/second/");
			if (idle) callbacks[0]();
			assert.equal(writes.mock.calls.length, 1);
			if (idle) callbacks[1]();
			else await vi.advanceTimersByTimeAsync(500);
			assert.equal(writes.mock.calls.length, 2);
			await api.apiGet("/third/");
			api.clearApiCache();
			assert.equal(vi.getTimerCount(), 0);
			if (idle) {
				assert.deepEqual(cancel.mock.calls, [[1], [3]]);
				callbacks[2]();
			}
			await vi.advanceTimersByTimeAsync(500);
			assert.deepEqual(
				writes.mock.calls.map(([key]) => key),
				["toolhub-api-cache:v1", "toolhub-api-cache:v1", "toolhub-api-revision:v1"]
			);
		} finally {
			writes.mockRestore();
			vi.unstubAllGlobals();
			vi.useRealTimers();
		}
	});
}

test("a transport that already aborted its stream does not emit a second close failure", async () => {
	const caller = new AbortController();
	const closed = vi.fn();
	const onFailure = (event) => {
		if (event.detail.operation === "response-close") closed();
	};
	window.addEventListener("toolhub:operation-failed", onFailure);
	try {
		globalThis.fetch = async (_path, { signal }) =>
			new Response(
				new ReadableStream({
					start(controller) {
						signal.addEventListener("abort", () => controller.error(signal.reason), { once: true });
					}
				})
			);
		const request = api.backendGetJson("/v1/me/", caller.signal);
		await Promise.resolve();
		caller.abort();
		await assert.rejects(request, { name: "AbortError" });
		assert.equal(closed.mock.calls.length, 0);
	} finally {
		window.removeEventListener("toolhub:operation-failed", onFailure);
	}
});

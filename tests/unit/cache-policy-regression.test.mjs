// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { test, afterEach, beforeEach, vi } from "vitest";
import * as api from "../../public_html/lib/core/api.js";
import { catalogSnapshot } from "../../public_html/lib/core/cache-lifetime.js";
import { searchToolCards } from "../../public_html/lib/core/tool-search.js";
import { publicList } from "../../public_html/lib/core/list-catalog.js";
import { setServerUser } from "../../public_html/lib/core/session.js";

const key = "toolhub-api-cache:v1";
beforeEach(() => api.clearApiCache());
afterEach(() => {
	api.clearApiCache();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

test("backend transient failures and cache directives never become durable answers", async () => {
	const fetch = vi
		.fn()
		.mockResolvedValueOnce(new Response(null, { status: 503 }))
		.mockResolvedValueOnce(Response.json({ a: 1 }, { headers: { "Cache-Control": "no-store" } }))
		.mockResolvedValueOnce(Response.json({ a: 2 }, { headers: { "Cache-Control": "private" } }))
		.mockResolvedValueOnce(Response.json({ a: 3 }));
	vi.stubGlobal("fetch", fetch);
	const read = () => api.backendGetJson("/v1/home/");
	assert.equal(await read(), null);
	assert.deepEqual(await read(), { a: 1 });
	assert.deepEqual(await read(), { a: 2 });
	assert.deepEqual(await read(), { a: 3 });
	assert.deepEqual(await read(), { a: 3 });
	assert.equal(fetch.mock.calls.length, 4);
});

test("a confirmed removal replaces a stale reply in memory and disk", async () => {
	vi.useFakeTimers();
	vi.stubGlobal(
		"fetch",
		vi
			.fn()
			.mockResolvedValueOnce(Response.json({ results: [] }))
			.mockResolvedValueOnce(new Response(null, { status: 404 }))
	);
	await api.apiGet("/recent/");
	api.flushApiCache();
	vi.setSystemTime(Date.now() + 301000);
	await api.apiGet("/recent/");
	await vi.advanceTimersByTimeAsync(1);
	api.flushApiCache();
	assert.equal(api.apiCached("/recent/"), false);
	assert.deepEqual(JSON.parse(localStorage.getItem(key)).entries, []);
});

test("hydrate newest valid rows, skip malformed paths and fence a delayed write from another tab", async () => {
	const now = Date.now();
	const entries = Array.from({ length: 48 }, (_, i) => [
		`/v1/catalog/tools/${i}/`,
		{ data: { name: String(i) }, ts: now - i }
	]);
	entries.unshift(["/v1/catalog/tools/%XX/", { data: {}, ts: now }]);
	localStorage.setItem(key, JSON.stringify({ entries }));
	assert.ok(api.apiCached("/tools/0/"));
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => Response.json({ name: "fresh" }))
	);
	await api.apiGet("/tools/fresh/");
	assert.ok(api.apiCached("/tools/0/"));
	assert.equal(api.apiCached("/tools/47/"), false);
	localStorage.setItem("toolhub-api-revision:v1", "next");
	localStorage.removeItem(key);
	api.flushApiCache();
	assert.equal(localStorage.getItem(key), null);
	assert.equal(api.apiCached("/tools/fresh/"), false);
});

test("strict pagination rejects truncation, inconsistent counts and stale server pages", async () => {
	const fetch = vi
		.fn()
		.mockResolvedValueOnce(Response.json({ count: 501, next: "more", results: [{}] }))
		.mockResolvedValueOnce(Response.json({ count: 2, results: [{}] }))
		.mockResolvedValueOnce(Response.json({ results: [{}] }, { headers: { "X-Toolhub-Evolved-Cache": "stale" } }));
	vi.stubGlobal("fetch", fetch);
	for (const path of ["/lists/", "/partial/", "/stale/"]) {
		await assert.rejects(api.paginate(path, {}, { pageSize: 50, maxPages: 10, requireComplete: true }));
	}
	assert.equal(fetch.mock.calls.length, 3);
});

test("list and search responses cannot restore a previous account's index after reset", async () => {
	const reply = Promise.withResolvers();
	vi.stubGlobal("fetch", async () => Response.json(await reply.promise));
	setServerUser("A");
	const search = searchToolCards(new URLSearchParams());
	const list = publicList("17");
	setServerUser("B");
	reply.resolve({ results: [{ name: "old" }], tools: [{ name: "old" }] });
	await Promise.all([assert.rejects(search, { name: "AbortError" }), assert.rejects(list, { name: "AbortError" })]);
	assert.equal(api.INDEX.old, undefined);
	setServerUser(null);
});

test("retry, coalesce and expire one derived snapshot", async () => {
	vi.useFakeTimers();
	const load = vi
		.fn()
		.mockRejectedValueOnce(new Error("offline"))
		.mockResolvedValueOnce(1)
		.mockResolvedValueOnce(2)
		.mockResolvedValueOnce(3);
	const read = catalogSnapshot(load);
	await assert.rejects(read(), /offline/);
	assert.deepEqual(await Promise.all(Array.from({ length: 10 }, read)), Array.from({ length: 10 }).fill(1));
	await vi.advanceTimersByTimeAsync(300000);
	assert.equal(await read(), 2);
	api.invalidateToolApiCache("new");
	assert.equal(await read(), 3);
});

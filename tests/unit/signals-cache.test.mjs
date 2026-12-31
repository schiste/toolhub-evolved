// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { afterEach, beforeEach, test, vi } from "vitest";
import { installStorage } from "./_storage-setup.mjs";
import { signalCacheViolations } from "../../tools/check-signal-cache.mjs";

test("signal gate rejects lifetime, shape and unbounded refresh regressions", () => {
	for (const [bad, good] of [
		[
			"import {memoizeAsync as once} from './util.js'; const listMemberships = once(load)",
			"const metadata = memoizeAsync(load)"
		],
		[
			"function readMembershipCache(){return parseJson(localStorage.getItem(LIST_MEMBERSHIPS_CACHE_KEY) || 'null')}",
			"function readMembershipCache(){const row = localStorage.getItem(LIST_MEMBERSHIPS_CACHE_KEY); if(row.length < limit) return parseJson(row)}"
		],
		[
			"function refreshEvolvedSummaries(){for(const b of batches) refreshEvolvedSummaryBatch(b)}",
			"function refreshEvolvedSummaries(){for(const b of batches) queueBatch(b)}"
		],
		[
			"function attachEvolvedSummaries(){for(const t of tools) stale.push(t.name)}",
			"function attachEvolvedSummaries(){for(const name of visible) stale.push(name)}"
		],
		[
			"function scheduleIdle(){requestIdleCallback(write)}",
			"function scheduleIdle(){const id=requestIdleCallback(write); return ()=>cancelIdleCallback(id)}"
		],
		[
			"function storeEvolvedSummary(){return {summary: keep ? old.summary : summary, ts}}",
			"function storeEvolvedSummary(){return {summary, ts, full:previous}}"
		]
	]) {
		assert.equal(signalCacheViolations(bad).length, 1, bad);
		assert.deepEqual(signalCacheViolations(good), [], good);
	}
});

const membershipKey = "toolhub-list-memberships:v1";
const summaryKey = "toolhub-tool-summaries:v1";
const minute = 60_000;
const day = 24 * 60 * minute;
const wait = { waitForFresh: true };
const detail = { ...wait, view: "full" };

beforeEach(() => {
	installStorage();
	vi.resetModules();
	vi.useFakeTimers();
	vi.stubGlobal("requestIdleCallback", undefined);
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

function answer(results) {
	return { ok: true, json: async () => ({ results, next: null }) };
}

function list(title) {
	return [{ id: "1", title, tools: [{ name: "tool" }] }];
}

test("a later seed supersedes pending and resolved membership crawls, including deferred badges", async () => {
	const signals = await import("../../public_html/lib/core/signals.js");
	const response = Promise.withResolvers();
	const fetch = vi.fn(() => response.promise);
	vi.stubGlobal("fetch", fetch);
	const first = signals.listMemberships();
	const tool = { name: "tool" };
	await signals.attachEndorsements([tool], { defer: true });
	assert.equal(tool.endorsement.count, 0);
	signals.seedListMemberships({ tool: list("Latest") });
	response.resolve(answer(list("Superseded")));
	const firstMap = await first;
	assert.equal(firstMap.get("tool")[0].title, "Latest");
	await vi.advanceTimersByTimeAsync(0);
	assert.equal(tool.endorsement.lists[0].title, "Latest");
	assert.equal(JSON.parse(localStorage.getItem(membershipKey)).entries[0][1][0].title, "Latest");
	signals.seedListMemberships({ tool: list("Newer") });
	signals.seedListMemberships({ tool: list("Cached") }, Date.now() - minute);
	await signals.attachEndorsements([tool], { defer: true });
	const newer = await signals.listMemberships();
	assert.equal(newer.get("tool")[0].title, "Newer");
	assert.equal(tool.endorsement.lists[0].title, "Newer");
	assert.equal(fetch.mock.calls.length, 1);
});

test("in-memory memberships revalidate once, update visible badges and expire after a day", async () => {
	const signals = await import("../../public_html/lib/core/signals.js");
	const fetch = vi.fn(async () => answer(list("Revalidated")));
	vi.stubGlobal("fetch", fetch);
	const tool = { name: "tool" };
	signals.seedListMemberships({ tool: list("Stale") }, Date.now() - 16 * minute);
	await signals.attachEndorsements([tool], { defer: true });
	assert.equal(tool.endorsement.lists[0].title, "Stale");
	const stale = await signals.listMemberships();
	assert.equal(stale.get("tool")[0].title, "Stale");
	await vi.advanceTimersByTimeAsync(0);
	assert.equal(tool.endorsement.lists[0].title, "Revalidated");
	const refreshed = await signals.listMemberships();
	assert.equal(refreshed.get("tool")[0].title, "Revalidated");
	assert.equal(fetch.mock.calls.length, 1);
	await vi.advanceTimersByTimeAsync(day + 60 * minute);
	fetch.mockResolvedValueOnce({ ok: false, status: 403 });
	const failed = await signals.listMemberships();
	assert.equal(failed.size, 0);
	const retry = await signals.listMemberships();
	assert.equal(retry.get("tool")[0].title, "Revalidated");
	assert.equal(fetch.mock.calls.length, 3);
});

test("oversized membership storage is rejected before parsing", async () => {
	const signals = await import("../../public_html/lib/core/signals.js");
	const text = JSON.stringify({ ts: Date.now(), entries: [["tool", list("x".repeat(450000))]] });
	localStorage.setItem(membershipKey, text);
	vi.stubGlobal("fetch", async () => answer(list("OK")));
	const parse = vi.spyOn(JSON, "parse");
	const fresh = await signals.listMemberships();
	assert.equal(fresh.get("tool")[0].title, "OK");
	assert.equal(
		parse.mock.calls.some(([value]) => value === text),
		false
	);
});

test("a newer card has its own score without extending a full summary's deadline, including after reload", async () => {
	const signals = await import("../../public_html/lib/core/signals.js");
	const fetch = vi.fn(async () => answer({ tool: { score: 1, person: "A" } }));
	vi.stubGlobal("fetch", fetch);
	const tool = { name: "tool" };
	const started = Date.now();
	await signals.attachEvolvedSummaries([tool], detail);
	await vi.advanceTimersByTimeAsync(4 * minute);
	signals.seedEvolvedSummaries({ tool: { score: 2 } });
	signals.seedEvolvedSummaries({ tool: { score: 0 } }, started);
	await signals.attachEvolvedSummaries([tool], wait);
	assert.deepEqual(tool.evolvedSummary, { score: 2 });
	await vi.advanceTimersByTimeAsync(1000);
	const stored = JSON.parse(localStorage.getItem(summaryKey));
	assert.equal(stored.tool.full.ts, started);
	vi.resetModules();
	const reloaded = await import("../../public_html/lib/core/signals.js");
	await reloaded.attachEvolvedSummaries([tool], detail);
	assert.deepEqual(tool.evolvedSummary, { score: 1, person: "A" });
	assert.equal(fetch.mock.calls.length, 1);
	await vi.advanceTimersByTimeAsync(2 * minute);
	fetch.mockResolvedValueOnce(answer({ tool: { score: 3, person: "B" } }));
	await reloaded.attachEvolvedSummaries([tool], detail);
	assert.deepEqual(tool.evolvedSummary, { score: 3, person: "B" });
	assert.equal(fetch.mock.calls.length, 2);
	await vi.advanceTimersByTimeAsync(day + 1);
	fetch.mockResolvedValueOnce({ ok: false, status: 503 });
	await reloaded.attachEvolvedSummaries([tool], detail);
	assert.equal(tool.evolvedSummary, undefined);
});

test("storage hydrates before live seeds and evicts the oldest entry, including numeric names", async () => {
	const signals = await import("../../public_html/lib/core/signals.js");
	const entries = Array.from({ length: 250 }, (_, i) => [
		String(i),
		{ ts: Date.now() + i - 250, summary: { score: i } }
	]);
	localStorage.setItem(summaryKey, JSON.stringify(Object.fromEntries(entries)));
	const fetch = vi.fn(async () => answer({}));
	vi.stubGlobal("fetch", fetch);
	signals.seedEvolvedSummaries({ live: { score: 500 } });
	const tools = [{ name: "live" }, { name: "249" }];
	await signals.attachEvolvedSummaries(tools, wait);
	assert.deepEqual(
		tools.map((t) => t.evolvedSummary.score),
		[500, 249]
	);
	assert.equal(fetch.mock.calls.length, 0);
	await signals.attachEvolvedSummaries([{ name: "0" }], wait);
	assert.equal(fetch.mock.calls.length, 1);
});

test("a home seed supersedes both active and still-idle card jobs", async () => {
	const signals = await import("../../public_html/lib/core/signals.js");
	const response = Promise.withResolvers();
	const fetch = vi.fn(() => response.promise);
	vi.stubGlobal("fetch", fetch);
	const jobs = [{ name: "active" }, { name: "idle" }];
	const pending = signals.attachEvolvedSummaries([jobs[0]], wait);
	await signals.attachEvolvedSummaries([jobs[1]]);
	signals.seedEvolvedSummaries({ active: { score: 4 }, idle: { score: 5 } });
	response.resolve(answer({ active: { score: 1 } }));
	await pending;
	await vi.advanceTimersByTimeAsync(1500);
	await signals.attachEvolvedSummaries(jobs, wait);
	assert.deepEqual(
		jobs.map((t) => t.evolvedSummary.score),
		[4, 5]
	);
	assert.equal(fetch.mock.calls.length, 1);
	assert.equal(JSON.parse(localStorage.getItem(summaryKey)).active.summary.score, 4);
});

function rows(prefix, count = 501) {
	return Array.from({ length: count }, (_, index) => ({ name: `${prefix}-${index}` }));
}

test("direct, idle and grace requests share three slots and stop after 50 unique visible names each", async () => {
	const signals = await import("../../public_html/lib/core/signals.js");
	const batches = [];
	let active = 0;
	let peak = 0;
	vi.stubGlobal("fetch", async (url) => {
		const names = new URL(url, "https://example.test").searchParams.get("names").split(",");
		batches.push(names);
		peak = Math.max(peak, ++active);
		await new Promise((resolve) => setTimeout(resolve, 750));
		active--;
		return answer(Object.fromEntries(names.map((name) => [name, { score: 7 }])));
	});
	const direct = rows("direct");
	direct.unshift({ name: "direct-0" });
	await signals.attachEvolvedSummaries(rows("idle"));
	const pending = signals.attachEvolvedSummaries(direct, wait);
	const grace = signals.attachEvolvedSummaries(rows("grace"), { graceMs: 250 });
	await vi.advanceTimersByTimeAsync(4_000);
	await Promise.all([pending, grace]);
	assert.equal(peak, 3);
	assert.ok(batches.length <= 9);
	assert.equal(batches.flat().length, 150);
	assert.ok(batches.every((batch) => batch.length <= 24));
	assert.equal(new Set(batches.flat()).size, 150);
	assert.ok(batches.flat().every((name) => Number(name.split("-")[1]) < 50));
	assert.equal(direct.filter((tool) => tool.evolvedSummary?.score === 7).length, 51);
});

test("an immediate request promotes matching idle work without a second batch", async () => {
	const signals = await import("../../public_html/lib/core/signals.js");
	const fetch = vi.fn(async () => answer({ tool: { score: 4 } }));
	vi.stubGlobal("fetch", fetch);
	const tool = { name: "tool" };
	await signals.attachEvolvedSummaries([tool]);
	await signals.attachEvolvedSummaries([tool], wait);
	assert.equal(tool.evolvedSummary.score, 4);
	await vi.advanceTimersByTimeAsync(2000);
	assert.equal(fetch.mock.calls.length, 1);
});

test("reset cancels idle writes and work, blocks late crawls and summaries, and preserves preferences", async () => {
	const signals = await import("../../public_html/lib/core/signals.js");
	const delayed = Promise.withResolvers();
	const crawl = Promise.withResolvers();
	const callbacks = [];
	const cancel = vi.fn();
	vi.stubGlobal("requestIdleCallback", (fn) => callbacks.push(fn));
	vi.stubGlobal("cancelIdleCallback", cancel);
	const fetch = vi.fn((url) => (String(url).includes("lists/") ? crawl.promise : delayed.promise));
	vi.stubGlobal("fetch", fetch);
	signals.setUserContext({ wiki: "en" });
	localStorage.setItem("thdemo:toolEdits", "keep");
	signals.seedEvolvedSummaries({ fresh: { score: 1 } });
	await signals.attachEvolvedSummaries([{ name: "idle" }]);
	const direct = rows("direct", 50);
	const pending = signals.attachEvolvedSummaries(direct, wait);
	const pendingLists = signals.listMemberships();
	const { resetCaches } = await import("../../public_html/lib/core/cache-lifetime.js");
	resetCaches("session");
	assert.equal(cancel.mock.calls.length, 2);
	for (const callback of callbacks) callback();
	delayed.resolve(answer({ "direct-0": { score: 3 } }));
	crawl.resolve(answer(list("Old")));
	await pending;
	const discarded = await pendingLists;
	assert.equal(discarded.size, 0);
	await vi.advanceTimersByTimeAsync(0);
	assert.equal(fetch.mock.calls.length, 4);
	assert.equal(localStorage.getItem(membershipKey), null);
	assert.equal(localStorage.getItem(summaryKey), null);
	assert.equal(direct[0].evolvedSummary, undefined);
	assert.equal(localStorage.getItem("thdemo:toolEdits"), "keep");
	assert.equal(signals.getUserContext().wiki, "en");
});

test("list-only invalidation drops the list seed but retains summaries", async () => {
	const signals = await import("../../public_html/lib/core/signals.js");
	vi.stubGlobal("fetch", async () => answer(list("Current")));
	signals.seedListMemberships({ tool: list("Old") });
	signals.seedEvolvedSummaries({ tool: { score: 4 } });
	signals.resetSignalCaches({ listsOnly: true });
	assert.equal(localStorage.getItem(membershipKey), null);
	const latest = await signals.listMemberships();
	assert.equal(latest.get("tool")[0].title, "Current");
	const tool = { name: "tool" };
	await signals.attachEvolvedSummaries([tool], wait);
	assert.equal(tool.evolvedSummary.score, 4);
});

test("an older full reply in the same clock tick fills the detail without overwriting a later card", async () => {
	const signals = await import("../../public_html/lib/core/signals.js");
	const response = Promise.withResolvers();
	vi.stubGlobal("fetch", () => response.promise);
	const tool = { name: "tool" };
	const pending = signals.attachEvolvedSummaries([tool], detail);
	signals.seedEvolvedSummaries({ tool: { score: 5 } });
	response.resolve(answer({ tool: { score: 3, person: "A" } }));
	await pending;
	assert.deepEqual(tool.evolvedSummary, { score: 3, person: "A" });
	await signals.attachEvolvedSummaries([tool], wait);
	assert.deepEqual(tool.evolvedSummary, { score: 5 });
});

test("idle work and missing-name backoff each retain at most 500 entries", async () => {
	const signals = await import("../../public_html/lib/core/signals.js");
	const names = [];
	vi.stubGlobal("fetch", async (url) => {
		names.push(...new URL(url, "https://example.test").searchParams.get("names").split(","));
		return answer({});
	});
	await Promise.all(Array.from({ length: 11 }, (_, i) => signals.attachEvolvedSummaries(rows(i, 50))));
	await vi.advanceTimersByTimeAsync(1_000);
	assert.equal(names.length, 500);
	assert.equal(names[0], "1-0");
	await signals.attachEvolvedSummaries([{ name: "1-0" }, { name: "extra" }], wait);
	assert.equal(names.length, 501);
	assert.equal(names.at(-1), "extra");
	await signals.attachEvolvedSummaries([{ name: "1-0" }, { name: "1-1" }], wait);
	assert.equal(names.length, 502);
	assert.equal(names.at(-1), "1-0");
});

test("an expired detail projection is removed while the card remains usable", async () => {
	const signals = await import("../../public_html/lib/core/signals.js");
	const tool = { name: "tool" };
	vi.stubGlobal("fetch", async () => answer({ tool: { score: 3, person: "A" } }));
	await signals.attachEvolvedSummaries([tool], detail);
	await vi.advanceTimersByTimeAsync(day - minute);
	signals.seedEvolvedSummaries({ tool: { score: 5 } });
	await vi.advanceTimersByTimeAsync(2 * minute);
	await signals.attachEvolvedSummaries([tool], wait);
	assert.deepEqual(tool.evolvedSummary, { score: 5 });
	await signals.attachEvolvedSummaries([tool], { view: "full" });
	assert.equal(tool.evolvedSummary, undefined);
	signals.resetSignalCaches();
	await vi.advanceTimersByTimeAsync(1000);
	assert.equal(localStorage.getItem(summaryKey), null);
});

test("list invalidation stops both kinds of attachment and a blocked storage write remains retryable", async () => {
	const signals = await import("../../public_html/lib/core/signals.js");
	const response = Promise.withResolvers();
	vi.stubGlobal("fetch", () => response.promise);
	const direct = { name: "tool" };
	const deferred = { name: "tool" };
	const pending = signals.attachEndorsements([direct]);
	await signals.attachEndorsements([deferred], { defer: true });
	signals.resetSignalCaches({ listsOnly: true });
	response.resolve(answer(list("Old")));
	await pending;
	assert.equal(direct.endorsement, undefined);
	assert.equal(deferred.endorsement.count, 0);
	assert.equal(localStorage.getItem(membershipKey), null);
	vi.spyOn(localStorage, "setItem").mockImplementationOnce(() => {
		throw new Error("quota");
	});
	signals.seedListMemberships({ tool: list("Fresh") });
	const latest = await signals.listMemberships();
	assert.equal(latest.get("tool")[0].title, "Fresh");
	signals.seedListMemberships({ tool: list("New") });
	assert.equal(JSON.parse(localStorage.getItem(membershipKey)).entries[0][1][0].title, "New");
});

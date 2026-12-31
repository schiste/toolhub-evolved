// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { afterEach, beforeEach, test, vi } from "vitest";
import { coreCpuViolations } from "../../tools/check-core-cpu.mjs";
import { cachedCanonicalTools, clearApiCache, INDEX, normalizeList } from "../../public_html/lib/core/api.js";
import { homeSnapshot } from "../../public_html/lib/core/home-data.js";
import { toolsForPerson } from "../../public_html/lib/core/people.js";
import { rankFitsFirst, setUserContext } from "../../public_html/lib/core/signals.js";
import { loadAllTools, nearestNeighbors } from "../../public_html/lib/core/similarity.js";
import { normalizeTool, toolBatch } from "../../public_html/lib/core/tool-normalizer.js";
import { searchToolCards } from "../../public_html/lib/core/tool-search.js";
import { setServerUser } from "../../public_html/lib/core/session.js";
import { installStorage } from "./_storage-setup.mjs";

beforeEach(() => {
	installStorage();
	setServerUser("Tester");
	clearApiCache();
});
afterEach(() => {
	setServerUser(null);
	vi.restoreAllMocks();
});

test("CPU checks reject repeated work in the catalog loops and allow bounded or single reads", () => {
	for (const [file, bad, good] of [
		[
			"signals",
			"function rankFitsFirst(t) { return t.sort(byFit); }",
			"function rankFitsFirst(t) { return t.filter(x => fitsContext(x, ctx)); }"
		],
		[
			"signals",
			"function rankFitsFirst(t) { for (const x of t) fitsContext(x); }",
			"function detail(t) { return fitsContext(t); }"
		],
		[
			"signals",
			"function attachEndorsements() { const c = readMembershipCache(); }",
			"function attachEndorsements() { const c = resolvedMemberships || readMembershipCache(); }"
		],
		[
			"similarity",
			"function nearestNeighbors() { for (const x of tools) sharedTermsForVector(x); }",
			"function nearestNeighbors() { return rows.sort(compare).slice(0, k).map(x => sharedTermsForVector(x)); }"
		],
		[
			"tool-search",
			"import {normalizeTool as n} from './api.js'; rows.map(t => n(t))",
			"const batch = toolBatch(); rows.map(t => batch.normalizeTool(t));"
		],
		[
			"home-data",
			"rows.map(t => toolBatch().normalizeTool(t))",
			"const f = toolBatch().normalizeTool; rows.map(t => f(t))"
		],
		["home-data", "rows.map(normalizeList)", "normalizeList(list); // rows.map(normalizeList)"],
		["author-index", "paginate(path, {}, {map: normalizeTool})", "paginate(path, {}, {map: readName})"]
	]) {
		const path = `lib/core/${file}.js`;
		assert.equal(coreCpuViolations(path, bad).length, 1, bad);
		assert.deepEqual(coreCpuViolations(path, good), [], good);
	}
});

test("a thousand matches need one score each and shared terms only for the selected neighbors", () => {
	const tools = Array.from({ length: 1000 }, (_, i) => ({ name: String(i), title: i < 2 ? "A" : "B" }));
	const vector = new Map([["kw:tag", 1]]);
	const lookup = vi.spyOn(vector, "get");
	const index = { tools, N: tools.length, df: new Map(), vectors: new Map(tools.map((tool) => [tool.name, vector])) };
	for (const k of [5, 0, -1, 2.7]) {
		lookup.mockClear();
		const result = nearestNeighbors({ keywords: ["tag"] }, index, k);
		assert.deepEqual(
			result,
			tools.slice(0, k).map((tool) => ({ tool, score: 1, shared: ["tag"] }))
		);
		assert.equal(lookup.mock.calls.length, tools.length + result.length);
	}
});

function recordReads() {
	const read = vi.spyOn(localStorage, "getItem");
	return (key) => read.mock.calls.filter(([name]) => name === key).length;
}

test("ranking preserves order, duplicates and input identity when unset with one context read per call", () => {
	const fit = { audiences: ["editor"] };
	const wiki = { forWikis: ["*.example.org"] };
	const rest = Array.from({ length: 141 }, (_, i) => ({ name: String(i) }));
	const tools = Object.freeze([...rest, fit, wiki, fit]);
	const reads = recordReads();
	assert.equal(rankFitsFirst(tools), tools);
	setUserContext({ wiki: "en.example.org", role: "editor" });
	assert.deepEqual(rankFitsFirst(tools), [fit, wiki, fit, ...rest]);
	assert.equal(reads("toolhub-context"), 2);
	assert.deepEqual(rankFitsFirst(tools, { role: "editor" }), [fit, fit, ...rest, wiki]);
	assert.equal(reads("toolhub-context"), 2);
});

async function deferredEvents(attachEndorsements, tools) {
	const events = vi.fn();
	document.addEventListener("toolhub:endorsements-refresh", events);
	try {
		await attachEndorsements(tools, { defer: true });
		return events;
	} finally {
		document.removeEventListener("toolhub:endorsements-refresh", events);
	}
}

test("resolved memberships skip storage, fingerprints and redundant events", async () => {
	vi.resetModules();
	const { attachEndorsements, seedListMemberships, listMemberships } =
		await import("../../public_html/lib/core/signals.js");
	const list = [{ id: "1", title: "Featured" }];
	seedListMemberships({ tool: list });
	await listMemberships();
	const reads = recordReads();
	const fingerprints = vi.spyOn(list, "map");
	const tools = [{ name: "tool" }, { name: "missing" }];
	const events = await deferredEvents(attachEndorsements, tools);
	assert.equal(tools[0].endorsement.lists, list);
	assert.equal(tools[1].endorsement.count, 0);
	assert.equal(reads("toolhub-list-memberships:v1"), 0);
	assert.equal(fingerprints.mock.calls.length, 0);
	assert.equal(events.mock.calls.length, 0);
});

test("after a changed title, deferred endorsements still apply all rows without comparing more lists", async () => {
	vi.resetModules();
	const { attachEndorsements, seedListMemberships, listMemberships } =
		await import("../../public_html/lib/core/signals.js");
	const shared = [{ id: 1, title: "Shared" }];
	const last = [{ id: 3, title: "Last" }];
	seedListMemberships({ a: shared, b: [{ id: "2", title: "Initial" }] });
	await listMemberships();
	const tools = ["a", "b", "c"].map((name) => ({ name }));
	const same = vi.spyOn(shared, "map");
	const later = vi.spyOn(last, "map");
	const pending = deferredEvents(attachEndorsements, tools);
	seedListMemberships({ a: shared, b: [{ id: 2, title: "Changed" }], c: last });
	const events = await pending;
	assert.deepEqual(
		events.mock.calls.map(([event]) => event.type),
		["toolhub:endorsements-refresh"]
	);
	assert.equal(tools[1].endorsement.lists[0].title, "Changed");
	assert.equal(tools[2].endorsement.lists, last);
	assert.equal(same.mock.calls.length + later.mock.calls.length, 0);
});

const draftRecord = (value) => JSON.stringify({ value });
const draftEditKey = "thdemo:v2:Tester:toolEdits";
const draftAnnotationKey = "thdemo:v2:Tester:toolAnnos";
function draftCounts() {
	const reads = recordReads();
	return () => [reads(draftEditKey), reads(draftAnnotationKey)];
}

test("list drafts respect precedence and own keys, and duplicate tools keep independent nested values", () => {
	const name = "__proto__";
	localStorage.setItem(
		draftEditKey,
		draftRecord({ [name]: { title: "Edit", keywords: ["tag"], validationErrors: [{ code: 1 }] } })
	);
	localStorage.setItem(
		draftAnnotationKey,
		draftRecord({ [name]: { title: "Annotation", deprecated: true, sponsor: [{ name: "One" }] } })
	);
	const counts = draftCounts();
	const [first, second, other] = normalizeList({ tools: [null, { name }, { name }, { name: "constructor" }] }).tools;
	assert.equal(first.title, "Annotation");
	assert.equal(other.edited, undefined);
	assert.equal(first.status.level, "red");
	first.keywords.push("extra");
	first.sponsor[0].name = "Two";
	first.editValidationErrors[0].code = 2;
	assert.equal(second.sponsor[0].name, "One");
	assert.deepEqual(second.keywords, ["tag"]);
	assert.equal(second.editValidationErrors[0].code, 1);
	assert.equal(INDEX[name], second);
	assert.deepEqual(counts(), [1, 1]);
	localStorage.removeItem(draftEditKey);
	localStorage.removeItem(draftAnnotationKey);
	assert.equal(normalizeTool({ name }).edited, undefined);
	assert.deepEqual(counts(), [2, 2]);
});

test("home lists and recent tools share a snapshot, search and profile batches take fresh ones", async () => {
	const rows = Array.from({ length: 144 }, (_, i) => ({ name: String(i) }));
	vi.spyOn(globalThis, "fetch").mockImplementation(async () => ({
		ok: true,
		json: async () => ({ lists: [{ tools: rows }, { tools: rows }], recentTools: rows, results: rows })
	}));
	const counts = draftCounts();
	const home = await homeSnapshot();
	assert.equal(home.recentTools.length, 144);
	assert.deepEqual(counts(), [1, 1]);
	localStorage.setItem(draftEditKey, draftRecord({ 0: { title: "Search" } }));
	const search = await searchToolCards(new URLSearchParams());
	assert.equal(search.results[0].title, "Search");
	assert.deepEqual(counts(), [2, 2]);
	localStorage.setItem(draftEditKey, draftRecord({ 0: { title: "Profile" } }));
	assert.equal(toolsForPerson({ tools: rows })[0].title, "Profile");
	assert.deepEqual(counts(), [3, 3]);
});

test("page mappers read the current drafts after each network boundary", async () => {
	let page = 0;
	vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
		page++;
		localStorage.setItem(draftEditKey, draftRecord({ entry: { title: String(page) } }));
		return {
			ok: true,
			json: async () => ({ next: page === 1 ? "next" : null, results: [{ name: "entry" }, { name: "entry" }] })
		};
	});
	const counts = draftCounts();
	const tools = await loadAllTools();
	assert.deepEqual(
		tools.map((tool) => tool.title),
		["1", "1", "2", "2"]
	);
	assert.equal(INDEX.entry, tools[3]);
	assert.deepEqual(counts(), [2, 2]);
});

test("a retired canonical batch reads overlays without repopulating the index", async () => {
	vi.spyOn(globalThis, "fetch").mockImplementation(async () => ({
		ok: true,
		json: async () => ({ results: [{ record: { name: "old" } }, { record: { name: "old" } }] })
	}));
	const counts = draftCounts();
	const pending = cachedCanonicalTools({ names: ["old"] });
	clearApiCache();
	localStorage.setItem(draftEditKey, draftRecord({ old: { title: "Edited" } }));
	const tools = await pending;
	assert.deepEqual(
		tools.map((tool) => tool.title),
		["Edited", "Edited"]
	);
	assert.equal(INDEX.old, undefined);
	assert.deepEqual(counts(), [1, 1]);
});

test("local and new tools share drafts lazily and skip malformed entries", () => {
	const reads = recordReads();
	const batch = toolBatch();
	assert.deepEqual(batch.normalizeList({ tools: [null, 3] }).tools, []);
	assert.equal(reads(draftEditKey) + reads(draftAnnotationKey), 0);
	localStorage.setItem(
		"thdemo:v2:Tester:toolNew",
		draftRecord({ a: { title: "A" }, bad: null, wrong: [], b: { title: "B" } })
	);
	localStorage.setItem(draftEditKey, draftRecord({ a: { title: "Edited" } }));
	localStorage.setItem(draftAnnotationKey, draftRecord({ b: { title: "Annotated" } }));
	assert.equal(batch.localToolBase("a", { title: "Local" }).title, "Edited");
	const created = batch.newTools();
	assert.deepEqual(
		created.map((tool) => tool.title),
		["Edited", "Annotated"]
	);
	assert.equal(INDEX.a, created[0]);
	assert.equal(INDEX.b, created[1]);
	assert.deepEqual([reads(draftEditKey), reads(draftAnnotationKey), reads("thdemo:v2:Tester:toolNew")], [1, 1, 1]);
});

test("reordered endorsements with equivalent numeric IDs refresh the rows silently", async () => {
	vi.resetModules();
	const { attachEndorsements, seedListMemberships, listMemberships } =
		await import("../../public_html/lib/core/signals.js");
	const list = [
		{ id: 1, title: "One" },
		{ id: 2, title: "Two" }
	];
	seedListMemberships({
		tool: [
			{ id: "2", title: "Two" },
			{ id: "1", title: "One" }
		]
	});
	await listMemberships();
	const tools = [{ name: "tool" }, { name: "missing" }];
	const pending = deferredEvents(attachEndorsements, tools);
	seedListMemberships({ tool: list });
	const events = await pending;
	assert.equal(tools[0].endorsement.lists, list);
	assert.equal(events.mock.calls.length, 0);
});

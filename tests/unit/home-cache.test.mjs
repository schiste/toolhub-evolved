// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { afterEach, beforeEach, test, vi } from "vitest";
import { resetCaches } from "../../public_html/lib/core/cache-lifetime.js";
import {
	cachedOwnTools,
	featuredLists,
	homeSections,
	homeSnapshot,
	ownToolsForHome
} from "../../public_html/lib/core/home-data.js";
import { setMessages } from "../../public_html/lib/core/i18n.js";
import { beginServerSession, setServerUser } from "../../public_html/lib/core/session.js";
import { demoStore, personalToolsCacheGet, toggleFav } from "../../public_html/lib/core/store.js";
import { INDEX, readTool } from "../../public_html/lib/core/tool-normalizer.js";
import { viewHome } from "../../public_html/views/home.js";

const api = vi.hoisted(() => ({
	apiGet: vi.fn(),
	backendGetJson: vi.fn(),
	backendReadTime: vi.fn(),
	cachedCanonicalTools: vi.fn(),
	getToolsByName: vi.fn(),
	paginate: vi.fn()
}));
const signals = vi.hoisted(() => ({
	attachEvolvedSummaries: vi.fn(),
	attachEndorsements: vi.fn(),
	seedEvolvedSummaries: vi.fn(),
	seedListMemberships: vi.fn()
}));
vi.mock("../../public_html/lib/core/api.js", async (orig) => ({ ...(await orig()), ...api }));
vi.mock("../../public_html/lib/core/signals.js", async (orig) => ({ ...(await orig()), ...signals }));

function account(title = "Published") {
	return {
		username: "Ada",
		personId: "person-ada",
		verified: [{ tool: { name: "owned", title }, relationships: [{ type: "maintainer" }] }],
		possible: [{ tool: { name: "owned", title: "Duplicate" } }],
		summaries: { owned: { health: { score: 45 } } }
	};
}

beforeEach(() => {
	vi.resetAllMocks();
	localStorage.clear();
	resetCaches("all");
	setServerUser("Ada");
	api.apiGet.mockResolvedValue({});
	api.backendGetJson.mockResolvedValue(account());
	api.backendReadTime.mockReturnValue(123);
	api.cachedCanonicalTools.mockImplementation(async ({ names }) =>
		names.toReversed().map((name) => readTool({ name }))
	);
	api.getToolsByName.mockResolvedValue([]);
});
afterEach(() => {
	setMessages({});
	document.dispatchEvent(new Event("toolhub:route-render-start"));
	document.body.replaceChildren();
	vi.restoreAllMocks();
});
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const names = () => [...document.querySelectorAll("article[data-tool]")].map((node) => node.dataset.tool);

async function mount() {
	document.dispatchEvent(new Event("toolhub:route-render-start"));
	const page = await viewHome();
	document.body.innerHTML = page.html;
	page.mount();
	await tick();
}

test("fresh and cached account cards apply drafts at read time and never publish personal metadata to INDEX", async () => {
	demoStore.set("toolEdits", { owned: { title: "Local edit" } });
	const fresh = await ownToolsForHome();
	assert.deepEqual(
		fresh.tools.map((tool) => tool.title),
		["Local edit"]
	);
	assert.equal(fresh.tools[0].accountPerson.id, "person-ada");
	assert.equal(personalToolsCacheGet("Ada").tools[0].title, "Published");
	demoStore.remove("toolEdits");
	assert.equal(cachedOwnTools().section.tools[0].title, "Published");
	demoStore.set("toolAnnos", { owned: { description: "New annotation" } });
	assert.equal(cachedOwnTools().section.tools[0].description, "New annotation");
	assert.equal(INDEX.owned, undefined);
	assert.equal(localStorage.getItem("toolhub-personal-tools:v2"), null);
	assert.deepEqual(signals.seedEvolvedSummaries.mock.calls, [[account().summaries, 123]]);
});

test.each(["session", "all", "tool", "list"])(
	"%s reset retires polluted v2 cards and clears only derived data",
	async (kind) => {
		await ownToolsForHome();
		localStorage.setItem("toolhub-personal-tools:v2", "old draft title");
		localStorage.setItem("thdemo:toolEdits", "untouched");
		localStorage.setItem("toolhub-context", "preferred project");
		resetCaches(kind);
		assert.equal(cachedOwnTools(), null);
		assert.equal(localStorage.getItem("toolhub-personal-tools:v2"), null);
		assert.equal(localStorage.getItem("thdemo:toolEdits"), "untouched");
		assert.equal(localStorage.getItem("toolhub-context"), "preferred project");
	}
);

test.each(["same name", "other account", "invalidation"])(
	"a late account response cannot replace or release a new request after %s",
	async (transition) => {
		const old = Promise.withResolvers();
		const latest = Promise.withResolvers();
		api.backendGetJson.mockReturnValueOnce(old.promise).mockReturnValueOnce(latest.promise);
		const pending = ownToolsForHome();
		if (transition === "invalidation") {
			resetCaches("tool");
		} else {
			setServerUser(null);
			setServerUser(transition === "other account" ? "Grace" : "Ada");
		}
		const current = ownToolsForHome();
		old.resolve(account("Discarded"));
		const discarded = await pending;
		assert.equal(discarded.status, "failed");
		assert.equal(cachedOwnTools(), null);
		assert.equal(INDEX.owned, undefined);
		assert.equal(signals.seedEvolvedSummaries.mock.calls.length, 0);
		const concurrent = ownToolsForHome();
		assert.equal(api.backendGetJson.mock.calls.length, 2);
		const username = transition === "other account" ? "Grace" : "Ada";
		latest.resolve({ ...account("Current"), username });
		const results = await Promise.all([current, concurrent]);
		assert.deepEqual(
			results.map((result) => result.tools[0].title),
			["Current", "Current"]
		);
		assert.notEqual(results[0].tools[0], results[1].tools[0]);
		assert.equal(cachedOwnTools().section.tools[0].title, "Current");
		assert.equal(signals.seedEvolvedSummaries.mock.calls.length, 1);
	}
);

test("signed-out and mismatched account reads cannot seed or persist private cards", async () => {
	setServerUser(null);
	const guest = await ownToolsForHome();
	assert.equal(guest.status, "failed");
	assert.equal(api.backendGetJson.mock.calls.length, 0);
	setServerUser("Other");
	const mismatched = await ownToolsForHome();
	assert.equal(mismatched.status, "failed");
	assert.equal(signals.seedEvolvedSummaries.mock.calls.length, 0);
	assert.equal(cachedOwnTools(), null);
});

test("ordered favorites and late summaries change on repaint without another account request", async () => {
	await mount();
	assert.deepEqual(names(), ["owned"]);
	assert.ok(document.querySelector(".tcard--health-unknown"));
	toggleFav("first");
	toggleFav("second");
	signals.attachEvolvedSummaries.mockImplementation(async (tools) => {
		for (const tool of tools) tool.evolvedSummary = { health: { grade: "good", score: 88 } };
	});
	await mount();
	assert.deepEqual(names(), ["first", "second", "owned"]);
	assert.ok(document.querySelector('[data-tool="owned"].tcard--health-great'));
	toggleFav("first");
	toggleFav("first");
	await mount();
	assert.deepEqual(names(), ["second", "first", "owned"]);
	toggleFav("first");
	await mount();
	assert.deepEqual(names(), ["second", "owned"]);
	assert.equal(api.backendGetJson.mock.calls.length, 1);
});

test("favorites changed in flight supersede the earlier names and suppress their fallback", async () => {
	const pending = Promise.withResolvers();
	toggleFav("old");
	api.cachedCanonicalTools.mockReturnValueOnce(pending.promise);
	await mount();
	toggleFav("old");
	toggleFav("new");
	pending.resolve([]);
	await tick();
	assert.deepEqual(names(), ["new", "owned"]);
	assert.equal(api.getToolsByName.mock.calls.length, 0);
	assert.equal(api.backendGetJson.mock.calls.length, 1);
});

test("a successful stale refresh replaces only owned tools and keeps unchanged favorites", async () => {
	const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() - 60000);
	await ownToolsForHome();
	clock.mockRestore();
	toggleFav("favorite");
	const pending = Promise.withResolvers();
	api.backendGetJson.mockReturnValueOnce(pending.promise);
	await mount();
	assert.deepEqual(names(), ["favorite", "owned"]);
	assert.match(document.body.textContent, /Published/);
	pending.resolve(account("Refreshed"));
	await tick();
	assert.deepEqual(names(), ["favorite", "owned"]);
	assert.match(document.body.textContent, /Refreshed/);
	assert.equal(api.cachedCanonicalTools.mock.calls.length, 1);
});

test("a stale card awaiting favorites cannot start a refresh after deletion", async () => {
	const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() - 60000);
	await ownToolsForHome();
	clock.mockRestore();
	toggleFav("old");
	const pending = Promise.withResolvers();
	api.cachedCanonicalTools.mockReturnValueOnce(pending.promise);
	await mount();
	resetCaches("session");
	pending.resolve([]);
	await tick();
	assert.deepEqual(names(), []);
	assert.equal(api.backendGetJson.mock.calls.length, 1);
	assert.equal(api.getToolsByName.mock.calls.length, 0);
	assert.equal(cachedOwnTools(), null);
});

test("late public Home data never seeds, indexes, or starts fallback reads after invalidation", async () => {
	const stale = Promise.withResolvers();
	api.backendGetJson.mockReturnValue(stale.promise);
	api.paginate.mockReturnValue(stale.promise.then((data) => data.lists));
	api.apiGet.mockReturnValue(
		stale.promise.then(() => {
			throw new Error("offline");
		})
	);
	const snapshot = homeSnapshot();
	const lists = featuredLists();
	const sections = homeSections(new URLSearchParams());
	resetCaches("list");
	stale.resolve({ lists: [{ id: "1", tools: [{ name: "late" }] }] });
	assert.equal(await snapshot, null);
	assert.deepEqual(await lists, []);
	await assert.rejects(sections, { name: "AbortError" });
	assert.equal(INDEX.late, undefined);
	assert.equal(api.cachedCanonicalTools.mock.calls.length, 0);
});

test("a composed Home uses original source times and the message catalog installed after import", async () => {
	setServerUser(null);
	setMessages({ "home.madeFor": "Choix", "home.wikiWikidata": "Projet", "home.anyone": "Tous" });
	const data = {
		lists: [],
		recentTools: [{ name: "recent" }],
		summaries: { recent: {} },
		endorsements: { recent: [] }
	};
	api.backendGetJson.mockResolvedValue(data);
	const page = await viewHome();
	for (const label of ["Choix", "Projet", "Tous"]) assert.ok(page.html.includes(label), label);
	assert.deepEqual(api.backendReadTime.mock.calls, [["/v1/home/"]]);
	assert.deepEqual(signals.seedEvolvedSummaries.mock.calls, [[data.summaries, 123]]);
	assert.deepEqual(signals.seedListMemberships.mock.calls, [[data.endorsements, 123]]);
});

test("the public Home request survives pending startup resolving to a guest", async () => {
	const pending = beginServerSession();
	const data = Promise.withResolvers();
	api.backendGetJson.mockReturnValueOnce(data.promise);
	const page = viewHome();
	pending.guest();
	setServerUser(null, { oauth: true, devLogin: false });
	data.resolve({ lists: [], recentTools: [], summaries: {}, endorsements: {} });
	const view = await page;
	assert.match(view.html, /community catalog/i);
});

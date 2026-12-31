// SPDX-License-Identifier: GPL-3.0-or-later
import { afterEach, expect, it, vi } from "vitest";
import { pagedGrid } from "../../public_html/lib/organisms/grid.js";
import { toolCard, toolGrid } from "../../public_html/lib/organisms/tool-card.js";
import { setUserContext } from "../../public_html/lib/core/signals.js";
import { setServerUser } from "../../public_html/lib/core/session.js";
import { demoStore, DEMO_KEYS } from "../../public_html/lib/core/store.js";
import { viewAuthor } from "../../public_html/views/authors.js";
import { viewSearch } from "../../public_html/views/search.js";
import { viewMyTools } from "../../public_html/views/my-tools.js";
import { viewFavorites, viewList, viewMyLists } from "../../public_html/views/lists.js";
import { viewFeaturedTools, viewHome } from "../../public_html/views/home.js";

const api = vi.hoisted(() => ({
	apiGet: vi.fn(),
	backendGetJson: vi.fn(),
	paginate: vi.fn(),
	getToolsByName: vi.fn(),
	cachedCanonicalTools: vi.fn()
}));
vi.mock("../../public_html/lib/core/api.js", async (orig) => ({ ...(await orig()), ...api }));
vi.mock("../../public_html/lib/core/signals.js", async (orig) => ({
	...(await orig()),
	attachEndorsements: vi.fn(),
	attachEvolvedSummaries: vi.fn()
}));

const rows = Array.from({ length: 101 }, (_, i) => ({
	name: `test-${i}`,
	title: `Test ${i}`,
	authors: ["A", "B"],
	audiences: ["editor"]
}));
const names = rows.map((row) => row.name);
const get = (selector) => document.querySelector(selector);
const cards = () => Array.from(document.querySelectorAll("article[data-tool]"), (card) => card.dataset.tool);
function mount(view) {
	document.body.innerHTML = view.html;
	view.mount?.();
}

afterEach(() => {
	vi.restoreAllMocks();
	document.body.replaceChildren();
	history.replaceState({}, "", "/");
	setServerUser(null);
	localStorage.clear();
});

it("uses one account snapshot per visible page and focuses the first new title", { timeout: 20_000 }, () => {
	setServerUser("Tester");
	setUserContext({ role: "editor" });
	demoStore.set(DEMO_KEYS.favorites, [names[1]]);
	const reads = vi.spyOn(localStorage, "getItem");
	const render = vi.fn(toolGrid);
	mount(pagedGrid("test", rows, render));
	expect(cards()).toEqual(names.slice(0, 48));
	expect(get(".grid-tools").getAttribute("role")).toBe("list");
	expect(get("[data-grid-prev]").disabled).toBe(true);
	expect(get('[data-fav="test-1"]').getAttribute("aria-pressed")).toBe("true");
	expect(get('[data-fav="test-0"]').getAttribute("aria-pressed")).toBe("false");
	expect(get(".signal--fit")).toBeTruthy();
	const hits = (key) => reads.mock.calls.filter(([name]) => name === key).length;
	expect(hits("toolhub-context")).toBe(1);
	expect(hits("thdemo:v2:Tester:favorites")).toBe(1);
	setUserContext(null);
	localStorage.setItem("thdemo:v2:Tester:favorites", JSON.stringify({ value: [names[48]] }));
	get("[data-grid-next]").click();
	expect(cards()).toEqual(names.slice(48, 96));
	expect(document.activeElement.getAttribute("href")).toBe("/tools/test-48");
	expect(get('[data-fav="test-48"]').getAttribute("aria-pressed")).toBe("true");
	expect(get(".signal--fit")).toBeNull();
	expect(get(".tcard__authors summary")).toBeTruthy();
	expect(hits("toolhub-context")).toBe(2);
	expect(hits("thdemo:v2:Tester:favorites")).toBe(2);
	setServerUser(null);
	// Retirement reads each collection once to retain unacknowledged changes.
	const retired = hits("thdemo:v2:Tester:favorites");
	get("[data-grid-next]").click();
	expect(cards()).toEqual(names.slice(96));
	expect(get("[role=status]").textContent).toBe("Showing 97–101 of 101");
	expect(get("[data-grid-next]").disabled).toBe(true);
	expect(get("[data-fav]")).toBeNull();
	expect(hits("thdemo:v2:Tester:favorites")).toBe(retired);
	expect(render.mock.calls.map(([batch]) => batch.length)).toEqual([48, 48, 5]);
});

it("restores the visible page only for same-route refreshes and ignores detached buttons", () => {
	const render = vi.fn((batch) => batch.map(({ name }) => `<a href="/tools/${name}">${name}</a>`).join(""));
	mount(pagedGrid("test", rows, render));
	get("[data-grid-next]").click();
	get("[data-grid-next]").click();
	get("[data-grid-prev]").click();
	expect(get("a").textContent).toBe(names[48]);
	const stale = get("[data-grid-next]");
	mount(pagedGrid("test", rows, render));
	expect(get("a").textContent).toBe(names[48]);
	stale.click();
	expect(render).toHaveBeenCalledTimes(5);
	history.replaceState({}, "", "/?q=changed");
	mount(pagedGrid("test", rows, render));
	expect(get("a").textContent).toBe(names[0]);
});

it("keeps the existing markup at 100 and reads fresh context for standalone cards", () => {
	const page = pagedGrid("short", rows.slice(0, 100), toolGrid);
	expect(page.mount).toBeUndefined();
	expect(page.html.match(/<article /g)).toHaveLength(100);
	expect(toolCard(rows[0])).not.toContain("signal--fit");
	setUserContext({ role: "editor" });
	expect(toolCard(rows[0])).toContain("signal--fit");
});

it("keeps native search links and the server pager separate from local paging", async () => {
	history.replaceState({}, "", "/search?page_size=144&page=2");
	api.apiGet.mockResolvedValue({ count: 400, results: rows, facets: {} });
	mount(await viewSearch());
	expect(get("[role=status]").textContent).toBe("Showing 145–192 of 400");
	expect(get("[data-grid-next]").textContent).toBe("Next › (193–240)");
	get("[data-grid-next]").click();
	expect(get(".tcard__title").getAttribute("href")).toBe("/tools/test-48");
	expect(location.search).toBe("?page_size=144&page=2");
	get('nav.pager [data-page="3"]').click();
	expect(location.search).toBe("?page_size=144&page=3");
});

it("pages complete featured, saved and public list results and preserves list links", { timeout: 20_000 }, async () => {
	const list = { id: 123, title: "All", tools: rows };
	api.paginate.mockResolvedValue([list, { ...list, id: 124 }]);
	api.apiGet.mockResolvedValue(list);
	api.getToolsByName.mockResolvedValue(rows);
	for (const view of [await viewFeaturedTools(), await viewFavorites(), await viewList("123")]) {
		mount(view);
		expect(cards()).toEqual(names.slice(0, 48));
		get("[data-grid-next]").click();
		get("[data-grid-next]").click();
		expect(cards()).toEqual(names.slice(96));
	}
	setServerUser("Tester");
	demoStore.set(
		DEMO_KEYS.lists,
		rows.map(({ name, title }) => ({ id: name, title, tools: [] }))
	);
	mount(viewMyLists());
	get("[data-grid-next]").click();
	expect(document.activeElement.getAttribute("href")).toBe("/lists/test-48");
});

it("retains the full author fallback and related-tool wrappers across pages", async () => {
	api.backendGetJson.mockResolvedValue({ status: "not_found" });
	api.paginate.mockResolvedValue(rows.map((tool) => ({ ...tool, authorObjs: [] })));
	mount(await viewAuthor("Ada"));
	expect(get(".author-page__tool-grid li .author-tool-card")).toBeTruthy();
	expect(cards()).toEqual(names.slice(0, 48));
	get("[data-grid-next]").click();
	expect(get("[data-grid-prev]").textContent).toBe("‹ Prev (1–48)");
	expect(cards()).toEqual(names.slice(48, 96));
});

it("mounts both deferred personal grids independently", async () => {
	setServerUser("Owner");
	demoStore.set(DEMO_KEYS.favorites, names);
	api.cachedCanonicalTools.mockResolvedValue(rows);
	api.backendGetJson.mockResolvedValue({ verified: rows.map((tool) => ({ tool })) });
	api.apiGet.mockResolvedValue({});
	mount(await viewHome());
	await vi.waitFor(() => expect(document.querySelectorAll("[data-grid-next]")).toHaveLength(2));
	get("[data-grid-next]").click();
	expect(cards()).toEqual([...names.slice(48, 96), ...names.slice(0, 48)]);
});

it("retains delegated generator actions and independently pages local submissions", async () => {
	setServerUser("Author");
	api.backendGetJson.mockResolvedValue({ verified: rows.map((tool) => ({ tool })) });
	demoStore.set(DEMO_KEYS.toolNew, Object.fromEntries(rows.map((row) => [row.name, row])));
	mount(await viewMyTools());
	expect(document.querySelectorAll("tbody tr")).toHaveLength(48);
	get('[data-grid="records"] [data-grid-next]').click();
	expect(document.activeElement.getAttribute("href")).toBe("/tools/test-48");
	get('[data-toolinfo-open="tool:test-48"]').click();
	expect(get("[data-toolinfo-choice]").value).toBe("tool:test-48");
	expect(get('[data-toolinfo-field="name"]').value).toBe("test-48");
	expect(cards()).toEqual(names.slice(0, 48));
	get('[data-grid="submissions"] [data-grid-next]').click();
	expect(cards()).toEqual(names.slice(48, 96));
});

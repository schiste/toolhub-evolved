// SPDX-License-Identifier: GPL-3.0-or-later
import { expect, it } from "vitest";
import { browserPayloadViolations } from "../../tools/check-browser-payload.mjs";

it.each([
	"function publicLists() { return rows.map(t => normalizeList(t)); }",
	"import { normalizeTool as read } from './api.js'; function searchListCandidates() { return rows.map(read); }",
	"function personalToolsCacheSet() { store({ tools: tools.slice(0,200) }); }",
	"function personalToolsCacheSet() { store({ tools }); }",
	"function personalToolCard(tool) { return {...tool}; }",
	"function personalToolCard(tool) { return tool; }",
	"apiGet(`/search/tools/`, {});",
	"whenIdle(() => hydrateHealthPopovers());",
	"apiGet('/search/tools/', {q:'maps'});",
	"paginate('/search/tools/', {view:'card'});",
	"import {apiGet as read} from './api.js'; read('/search/tools/', {include_facets:'false'});",
	"function cardSearchParams(filters) { const p = new URLSearchParams(filters); p.set('view','full'); return p; }",
	"hydrateHealthPopovers(document);",
	"function enrichHomeTools() { attachEvolvedSummaries([...featured, ...recentTools]); }",
	"function homeSectionsModel() { attachEvolvedSummaries(featured); }",
	"attachEvolvedSummaries(cards, {view: 'full'});",
	"import { SUMMARY_VIEW_FULL as large } from './signals.js'; attachEvolvedSummaries(cards, {view: large});",
	"import { getTool as detail } from './api.js'; detail(name);"
])("rejects excess browser payload in %s", (source) => {
	expect(browserPayloadViolations("views/home.js", source)).toEqual([expect.stringMatching(/^views\/home\.js:1 /)]);
});

it.each([
	"function publicLists() { return rows.map(listOverview); }",
	"function publicList() { return normalizeList(record); }",
	"function personalToolsCacheSet() { store({tools: tools.slice(0,200).map(t => personalToolCard(t))}); }",
	"hydrateHealthPopovers(disclosure);",
	"apiGet('/search/tools/', cardSearchParams(filters));",
	"apiGet('/search/tools/', {view:'card', include_facets:'false'});",
	"paginate('/search/tools/', Object.fromEntries(cardSearchParams(filters)));",
	"apiGet('/search/facets/', filters);",
	"function enrichHomeTools() { attachEvolvedSummaries([...featuredRanked, ...mostListedRanked]); }",
	"attachEvolvedSummaries(cards, {graceMs: 250});",
	"card.addEventListener('pointerenter', () => getTool(name));",
	"// hydrateHealthPopovers()"
])("permits browser projections in %s", (source) => {
	expect(browserPayloadViolations("views/home.js", source)).toEqual([]);
});

it("keeps tool detail, write loads and deliberate hover reads", () => {
	const source = "getTool(name); attachEvolvedSummaries([tool], {view: SUMMARY_VIEW_FULL});";
	expect(browserPayloadViolations("views/tool.js", source)).toEqual([]);
	expect(browserPayloadViolations("views/toolforms.js", "getTool(name);")).toEqual([]);
	expect(browserPayloadViolations("lib/organisms/quickview.js", "onHover(() => getTool(name));")).toEqual([]);
});

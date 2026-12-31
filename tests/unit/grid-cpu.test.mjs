// SPDX-License-Identifier: GPL-3.0-or-later
import { expect, it } from "vitest";
import { gridCpuViolations } from "../../tools/check-grid-cpu.mjs";

it.each([
	["toolCard", "fitChip(tool)", "fitChip(tool, snapshot.context)"],
	["toolCard", "favBtn(tool.name)", "renderFavoriteButton(tool.name, favorites.has(tool.name))"],
	[
		"toolGrid",
		"tools.map(tool => getUserContext())",
		"const context = getUserContext(); tools.map(tool => fitChip(tool,context))"
	],
	[
		"toolGrid",
		"grid(cls, tools, tool => toolCard(tool))",
		"const data = cardSnapshot(); grid(cls, tools, tool => toolCard(tool, {}, data))"
	],
	[
		"toolGrid",
		"for (const tool of tools) favNames().includes(tool.name)",
		"const names = new Set(favNames()); for(const tool of tools) names.has(tool.name)"
	],
	["directoryToolResult", "toolCard(tool)", "toolCard(tool, {}, snapshot)"],
	["viewSearch", "results.map(tool => toolCard(tool))", 'pagedGrid("results",results,toolGrid); toolGrid(local)'],
	["viewList", 'grid("grid-tools", tools, render)', 'pagedGrid("list",tools,toolGrid)'],
	[
		"viewMyLists",
		'grid("grid-lists", cards, listCard)',
		'pagedGrid("lists",cards, rows=>grid("grid-lists",rows,listCard))'
	],
	["viewFeaturedTools", "toolsGridHTML(ranked)", 'pagedGrid("featured",ranked,toolGrid)'],
	["personalToolsSectionHTML", "toolGrid(section.tools)", "pagedGrid(key,section.tools,toolGrid)"],
	["viewMyTools", "toolsTable(tools,keys)", 'pagedGrid("records",tools,rows => toolsTable(rows,keys))'],
	["pagedGrid", "render(items)", "render(items.slice(offset,end))"]
])("guards %s against %s", (scope, bad, good) => {
	const check = (body) => gridCpuViolations("cards.js", `export function ${scope}(){\n${body}\n}`);
	expect(check(bad)[0]).toMatch(/^cards\.js:2 /);
	expect(check(good)).toEqual([]);
});

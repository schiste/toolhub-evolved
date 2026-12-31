// SPDX-License-Identifier: GPL-3.0-or-later
import { expect, it } from "vitest";
import { viewCpuViolations } from "../../tools/check-view-cpu.mjs";

it.each([
	["workColumns", "columns.includes(key)", "columns.add(key)"],
	["aggregateCoverage", "wikis.sort()[0]", "for (const wiki of wikis) add(wiki)"],
	["aggregateCoverage", "wikis.filter(w => w.active).length", "if (active) count++"],
	[
		"graphFacetValues",
		"items.sort((a,b) => a.localeCompare(b, undefined, options))",
		"items.sort(facetLabels.compare)"
	],
	["graphFacetValues", "items.sort((a,b) => new Intl.Collator().compare(a,b))", "items.sort(facetLabels.compare)"],
	["sortRecentRows", "rows.sort((a,b) => ts(a) - ts(b))", "rows.map(r => ts(r)).sort((a,b) => a-b)"],
	[
		"sortRecentRows",
		"rows.sort((a,b) => collator.compare(value(a),value(b)))",
		"rows.sort((a,b) => collator.compare(a.key,b.key))"
	],
	[
		"viewSearch",
		"items.toSorted((a,b) => completeness(a).filled - completeness(b).filled)",
		"items.map(r => completeness(r).filled).sort()"
	],
	["bindListCandidateSearch", "items.map(t => work.tools.includes(t.name))", "items.map(t => selected.has(t.name))"],
	[
		"renderListEdit",
		'el.addEventListener("click", () => renderTools())',
		'renderTools(); el.addEventListener("click", () => row.remove())'
	],
	["renderListEdit", 'el.addEventListener("click", () => {toolsEl.innerHTML = html})', "toolsEl.innerHTML = html"],
	[
		"viewRecent",
		"enrichRecentOwnersProgressively(names, () => {for (const row of merged) update(row)})",
		"enrichRecentOwnersProgressively(names, () => {for (const row of rows.get(name)) update(row)})"
	],
	["updateRecentOwnerCells", "$$(selector, root)", "cells.get(toolName)"],
	[
		"renderStyleguideTokens",
		"collectCustomPropertyNames(); collectCustomPropertyNames()",
		"const names = collectCustomPropertyNames()"
	],
	[
		"renderStyleguideTokens",
		"groups.forEach(group => collectCustomPropertyNames(group))",
		"const props = collectCustomPropertyNames(); groups.forEach(group => render(props,group))"
	],
	[
		"renderStyleguideTokens",
		"families.map(f => renderTokenTarget(f))",
		"for (const gallery of galleries) renderTokenTarget(gallery)"
	],
	["renderTokenTarget", "resolveTokenValues(names, prop)", "values.get(name)"]
])("guards %s against %s", (name, violation, control) => {
	const check = (body) => viewCpuViolations("view.js", `export function ${name}() {\n${body}\n}`);
	expect(check(violation)[0]).toMatch(/^view\.js:2 /);
	expect(check(control)).toEqual([]);
});

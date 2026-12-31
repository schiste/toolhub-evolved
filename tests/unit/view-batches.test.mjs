// SPDX-License-Identifier: GPL-3.0-or-later
import { expect, it } from "vitest";
import { viewBatchViolations } from "../../tools/check-view-batches.mjs";

it.each([
	["readPersonalToolsCache", "rows.map(normalizeTool)", "rows.map(toolBatch().normalizeTool)"],
	["resolvedTools", "rows.map(row => normalizeTool(row.tool))", "rows.map(row => normalize(row.tool))"],
	["resolvedTools", "rows.map(toolBatch().normalizeTool)", "rows.map(normalize)"],
	[
		"myTools",
		"resolvedTools(a, toolBatch().normalizeTool); resolvedTools(b, toolBatch().normalizeTool)",
		"const batch = toolBatch(); resolvedTools(a, batch.normalizeTool); resolvedTools(b, batch.normalizeTool)"
	],
	["directoryToolResult", "normalizeTool(row.tool)", "normalize(row.tool)"],
	[
		"directoryToolSection",
		"directoryToolResult(row, normalizeTool)",
		"directoryToolResult(row, batch.normalizeTool)"
	],
	[
		"localStrip",
		"rows.map(row => localToolBase(row.name,row))",
		"rows.map(row => batch.localToolBase(row.name,row))"
	],
	["localStrip", "rows.map(row => toolBatch().localToolBase(row.name,row))", "localToolBase(name, row)"],
	["addToolSubGrid", "Object.keys(toolNewMap()).map(n => newToolBase(n))", "toolBatch().newTools()"],
	[
		"authorInlineList",
		"rows.map(row => personForRelationshipLabel(people, row.name, role))",
		"const lookup = relationshipLabelLookup(people, role); rows.map(row => lookup(row.name))"
	],
	[
		"authorInlineList",
		"for (const row of rows) relationshipLabelLookup(people, role)(row.name)",
		"personForRelationshipLabel(people, label, role)"
	]
])("guards %s against %s", (name, violation, control) => {
	const check = (body) => viewBatchViolations("view.js", `function ${name}() {\n${body}\n}`);
	expect(check(violation)[0]).toMatch(/^view\.js:2 /);
	expect(check(control)).toEqual([]);
});

it("checks imported aliases without matching strings, comments or unrelated helpers", () => {
	const source = `import { normalizeTool as read } from "./api.js";
import * as api from "./api.js";
function resolvedTools() {
	rows.map(read);
	rows.map(row => api.normalizeTool(row));
	return "rows.map(normalizeTool)"; // rows.map(read)
}
function other() { rows.map(read) }`;
	expect(viewBatchViolations("view.js", source)).toEqual([
		expect.stringMatching(/:4 /),
		expect.stringMatching(/:5 /)
	]);
});

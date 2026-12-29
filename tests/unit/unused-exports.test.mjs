// SPDX-License-Identifier: GPL-3.0-or-later
import { expect, test } from "vitest";
import { unusedExports } from "../../tools/unused-exports.mjs";

test("entry exports need another reader, not a local call or test title", () => {
	const files = new Map([
		["public_html/main.js", "export function runTask() {}\nrunTask();"],
		["tests/unit/example.mjs", '/* runTask */\ntest("runTask example", () => {});']
	]);
	expect(unusedExports(files)).toEqual([{ file: "public_html/main.js", line: 1, name: "runTask" }]);
	files.set("tests/unit/example.mjs", 'import * as app from "../../public_html/main.js"; app.runTask();');
	expect(unusedExports(files)).toEqual([]);
});

test("computed keys are references and template examples are not declarations", () => {
	expect(
		unusedExports(
			new Map([
				["tools/sample.mjs", "export const probe = 1;\nconst example = `\nexport const sample = 2;\n`;"],
				["tests/unit/example.mjs", 'app["probe"];']
			])
		)
	).toEqual([]);
});

test("test consumers cannot keep an unrouted view or a forwarding export live", () => {
	const files = new Map([
		["public_html/views/forms.js", "export function viewOld() {}"],
		["public_html/lib/api.js", 'export { flag } from "./policy.js";'],
		["tests/unit/demo.mjs", "demo.viewOld(); api.flag();"]
	]);
	expect(
		unusedExports(files)
			.map((issue) => issue.name)
			.sort()
	).toEqual(["flag", "viewOld"]);
	files.set(
		"public_html/main.js",
		'import {flag as enabled} from "./lib/api.js";\nimport {viewOld} from "./views/forms.js";'
	);
	expect(unusedExports(files)).toEqual([]);
});

test("test references alone cannot keep an isolated browser declaration live", () => {
	const files = new Map([
		["public_html/adapter.js", "export function oldAdapter() {}\nexport function resetForTests() {}"],
		["tests/unit/demo.mjs", "module.oldAdapter(); module.resetForTests();"]
	]);
	expect(unusedExports(files).map((issue) => issue.name)).toEqual(["oldAdapter"]);
	files.set("public_html/main.js", 'import {oldAdapter} from "./adapter.js"; oldAdapter();');
	expect(unusedExports(files)).toEqual([]);
});

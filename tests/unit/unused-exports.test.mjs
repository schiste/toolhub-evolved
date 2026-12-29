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

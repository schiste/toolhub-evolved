// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

test("the browser type gate scans JSDoc and declarations without flagging prose", () => {
	const dir = mkdtempSync(join(tmpdir(), "browser-types-"));
	try {
		const js = join(dir, "input.js");
		const declaration = join(dir, "input.d.ts");
		writeFileSync(
			js,
			[
				"/** Can accept any value. @param {unknown} value */",
				"/** @type {Record<string, any>} */",
				"const data = {};",
				"// @ts-ignore",
				"const x = /** @type {Tool} */ (/** @type {unknown} */ (data));"
			].join("\n")
		);
		writeFileSync(declaration, "type Example = Array<any>;");
		const result = spawnSync(process.execPath, ["tools/check-browser-types.mjs", js, declaration], {
			encoding: "utf8"
		});
		assert.equal(result.status, 1, result.stderr);
		assert.match(result.stderr, /input\.js:2:\d+: explicit any/);
		assert.match(result.stderr, /input\.js:4: unsafe type override/);
		assert.match(result.stderr, /input\.js:5: unsafe type override/);
		assert.match(result.stderr, /input\.d\.ts:1:\d+: explicit any/);
		assert.equal(result.stderr.trim().split("\n").length, 4);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

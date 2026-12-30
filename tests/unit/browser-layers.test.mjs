// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { test } from "vitest";
import { checkLayers } from "../../tools/check-browser-layers.mjs";

test("browser layer gate checks type edges, store imports and renamed requests", () => {
	const errors = checkLayers([
		["lib/core/form.js", '/** @type {import("../molecules/form.js").Label} */'],
		["lib/atoms/user.js", 'import { user } from "../core/store.js"'],
		["views/form.js", 'import { serverWrite as save } from "../lib/core/serversync.js"'],
		["views/account.js", 'import { profile } from "../lib/core/accounts.js"']
	]);
	assert.equal(errors.length, 3);
});

test("cycle detection follows lazy imports past eight hops", () => {
	const files = Array.from({ length: 11 }, (_, i) => [`views/${i}.js`, `import("./${(i + 1) % 11}.js")`]);
	assert.match(checkLayers(files).join("\n"), /cycle/);
	assert.deepEqual(checkLayers(files.slice(1)), []);
});

test("namespace imports and JSDoc type imports cannot bypass layer rules", () => {
	assert.equal(
		checkLayers([
			["lib/core/contracts.js", '/** @import {Badge} from "../molecules/badge.js" */'],
			["views/tool.js", 'import * as client from "../lib/core/api.js"']
		]).length,
		2
	);
});

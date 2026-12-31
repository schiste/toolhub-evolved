// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { test } from "vitest";
import { cacheLifetimeViolations as check } from "../../tools/check-cache-lifetime.mjs";

test("reject new module caches, raw storage writes and permanent catalog builders", () => {
	for (const source of [
		"export const cache=new Map()",
		"globalThis.localStorage['setItem']('a','1')",
		"localStorage.setItem('a','1')",
		"function f(){window['localStorage'].setItem('a', '1')}"
	]) {
		assert.equal(check("views/test.js", source).length, 1);
	}
	assert.equal(check("lib/core/graph.js", "const graph = memoizeAsync(build)").length, 1);
	assert.equal(check("lib/core/api.js", "setBoundedCacheEntry(backendGetCache,path,{data:null})").length, 1);
	assert.deepEqual(check("lib/core/store.js", "localStorage.setItem('k','v')"), []);
	assert.deepEqual(check("lib/core/api.js", "const apiCache=new Map();function f(){return new Map()}"), []);
});

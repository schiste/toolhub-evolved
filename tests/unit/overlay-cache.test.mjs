// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { test } from "vitest";
import { overlayCacheViolations } from "../../tools/check-overlay-cache.mjs";

test("the overlay check rejects shared storage, cache purges and unconfirmed collection replacements", () => {
	for (const [file, bad, good] of [
		["store", "localStorage.getItem(DEMO_NS + key)", "localStorage.getItem(overlayPrefix(username) + key)"],
		["store", 'localStorage.setItem("thdemo:favorites", value)', 'localStorage.setItem("toolhub-theme", theme)'],
		[
			"store",
			`localStorage.removeItem(\`thdemo:\${key}\`)`,
			`const key = \`\${DEMO_NS}v2:\${encodeURIComponent(username)}:\``
		],
		["api", "demoStore.clearAll()", "publicApiCacheClear()"],
		["api", "localStorage.clear()", 'localStorage.removeItem("cache")'],
		["serversync", "demoStore.set(key, remote)", "hydrateOverlay(identity, key, remote)"],
		["serversync", "if (!invalid.has(key)) push(key, value)", "if (hydrated.has(key)) push(key, value)"],
		[
			"serversync",
			"await backendPutJson(path, data, token)",
			"const saved = await backendPutJson(path, data, token)"
		]
	]) {
		const path = `lib/core/${file}.js`;
		assert.equal(overlayCacheViolations(path, bad).length, 1, bad);
		assert.deepEqual(overlayCacheViolations(path, good), [], good);
	}
	assert.deepEqual(overlayCacheViolations("views/account-settings.js", "demoStore.clearAll()"), []);
});

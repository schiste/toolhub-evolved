// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { test } from "vitest";
import { homeCacheViolations } from "../../tools/check-home-cache.mjs";

const home = "views/home.js";
const data = "lib/core/home-data.js";
const store = "lib/core/store.js";

test.each([
	[home, 'import { t as label } from "./i18n.js"; const text = label("key")', 'const text = () => t("key")'],
	[
		store,
		"function personalToolsCacheSet() { localStorage.setItem(k, cards) }",
		"function personalToolsCacheSet() { active = cards }"
	],
	[home, "personalToolsCacheSet(key, model.tools)", "favNames()"],
	[home, "function personalHome() { m.set(k, { model }) }", "function personalHome() { m.set(k, request) }"],
	[data, "function ownToolsForHome() { batch.normalizeTool(r) }", "function ownToolsForHome() { batch.readTool(r) }"],
	[data, "function fetchPersonalTools() { batch.readTool(r) }", "function fetchPersonalTools() { readBase(r) }"],
	[data, "seedEvolvedSummaries(scores)", "seedEvolvedSummaries(scores, updatedAt)"],
	[home, "seedListMemberships(data)", "seedListMemberships(data, updatedAt)"],
	[store, 'getItem("toolhub-personal-tools:v2")', 'removeItem("toolhub-personal-tools:v2")']
])("Home cache checks reject %s %s and allow its control", (file, bad, good) => {
	assert.equal(homeCacheViolations(file, bad).length, 1);
	assert.deepEqual(homeCacheViolations(file, good), []);
});

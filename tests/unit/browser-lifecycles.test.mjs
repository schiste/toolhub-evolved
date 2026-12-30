// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { test } from "vitest";
import { lifecycleViolations } from "../../tools/check-browser-lifecycles.mjs";

test("conflicting statuses are rejected in a single scope", () => {
	for (const source of [
		"let isSubmitting = true, isError = false, isSuccess = false",
		"const task = { pending: true, failed: false, done: false }",
		"/** @typedef {{ loading?: boolean, error?: boolean }} Card */"
	]) {
		assert.equal(lifecycleViolations("module", source).length, 1);
	}
});
test("independent scopes and native controls remain independent", () => {
	assert.deepEqual(
		lifecycleViolations("module", "let pending=true, disabled=true; function run(){let done=false, failed=false}"),
		[]
	);
});

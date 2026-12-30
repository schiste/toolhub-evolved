// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { test } from "vitest";
import { failureViolations } from "../../tools/check-browser-failures.mjs";
test("reject empty handlers and discarded outcomes", () => {
	for (const source of [
		"try{read()}catch{/* ignore */}",
		"run().catch(()=>{})",
		"run().catch(()=>undefined)",
		"run().catch(()=>false)",
		"run().catch(()=>({results:[]}))",
		"run().catch(()=>[])",
		"await Promise.allSettled(items)",
		"Promise.allSettled(items).then(()=>undefined)"
	]) {
		assert.equal(failureViolations("example", source).length, 1, source);
	}
});
test("accept handled failures and inspected outcomes", () => {
	assert.deepEqual(
		failureViolations(
			"example",
			"try{read()}catch(e){if(!cancelled(e))throw e;} Promise.allSettled(items).then(reportResults);"
		),
		[]
	);
});

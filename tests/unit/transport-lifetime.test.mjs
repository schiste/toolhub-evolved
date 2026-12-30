// SPDX-License-Identifier: GPL-3.0-or-later
import { it, expect } from "vitest";
import { transportViolations } from "../../tools/check-transport-lifetime.mjs";

const check = (source) => transportViolations("lib/core/api.js", source);

it("rejects unbounded fetches, raw body reads and unowned persistence", () => {
	expect(check('fetch(path, {method: "POST"})')).toHaveLength(1);
	expect(check("const r = await fetchRead(path); await r.json()")).toHaveLength(1);
	expect(transportViolations("lib/core/explorer.js", "await response.text()")).toHaveLength(1);
	expect(
		check("function requestWithDeadline() { fetch(path, {signal: caller.signal}); clearTimeout(timer); }")
	).toHaveLength(2);
	expect(
		check("function persistApiCache() { requestIdleCallback(save); setTimeout(save); } function clearApiCache() {}")
	).toHaveLength(3);
});

it("allows transport-owned work, fixtures in example strings and unrelated timers", () => {
	expect(
		check(`
		async function requestWithDeadline() {
			const controller = new AbortController();
			const timer = setTimeout(() => controller.abort(), timeout);
			try { return await readResponseBody(await fetch(path, { signal: controller.signal })); }
			finally { clearTimeout(timer); caller.removeEventListener('abort', abort); }
		}
		function readResponseBody(res) { return res.json(); }
		function persistApiCache() { const handle = requestIdleCallback(save); }
		function flushApiCache() { cancelApiPersistence(); }
		function pause() { setTimeout(resume); }
		const example = 'await fetch(path); await response.text()';
	`)
	).toEqual([]);
});

it("rejects releasing the deadline while the consumer promise is still pending", () => {
	expect(
		check(`
		async function requestWithDeadline() {
			const controller = new AbortController();
			const timer = setTimeout(() => controller.abort(), timeout);
			try { return consume(await fetch(path, {signal: controller.signal})); }
			finally { clearTimeout(timer); caller.removeEventListener('abort', abort); }
		}
	`)
	).toHaveLength(1);
});

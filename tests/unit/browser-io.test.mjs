// SPDX-License-Identifier: GPL-3.0-or-later
import { expect, it } from "vitest";
import { browserIoViolations } from "../../tools/check-browser-io.mjs";

it("keeps raw fetch out of browser leaves, including property calls", () => {
	const file = "lib/organisms/leaf.js";
	expect(browserIoViolations(file, 'fetch(url); window.fetch(url); globalThis["fetch"]?.(url)')).toHaveLength(3);
	expect(browserIoViolations(file, '// fetch(url)\nconst example = "fetch(url)"; apiGet(url)')).toEqual([]);
	expect(browserIoViolations("lib/core/api.js", "fetch(url)")).toEqual([]);
});

it("detects unbounded per-name reads inside callbacks and failure handlers", () => {
	const file = "lib/core/api.js";
	const bad = `
		import { getTool as read } from "./api.js";
		const load = async name => read(name);
		names.map(getTool);
		Promise.all(names.map(name => getTool(name).catch(onFail)));
		names.flatMap(async name => await api.getTool(name));
		Array.from(names, load);
		names.forEach(name => retry(() => getTool(name)));
		names.map(name => retry(getTool, name)); `;
	expect(browserIoViolations(file, bad)).toHaveLength(6);
	expect(
		browserIoViolations(
			file,
			`
		async function worker() { await getTool(queue.pop()); }
		await Promise.all(Array.from({ length: 4 }, worker));
		names.map(name => results.get(name));`
		)
	).toEqual([]);
});

it("requires the home cache read to start in a rejection handler", () => {
	const file = "lib/core/home-data.js";
	expect(browserIoViolations(file, "await Promise.all(requests); if (failed) await cachedCanonicalTools()")).toEqual([
		expect.stringContaining("first section failure")
	]);
	expect(
		browserIoViolations(
			file,
			`
		let pending;
		const failed = () => { pending ??= cachedCanonicalTools().catch(onFail); };
		await Promise.all([list.catch(failed), recent.catch(failed)]);
		await pending;`
		)
	).toEqual([]);
});

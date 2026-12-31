// SPDX-License-Identifier: GPL-3.0-or-later
import { it, expect } from "vitest";
import { resourceViolations } from "../../tools/check-browser-resources.mjs";
it.each([
	"const observer = new MutationObserver(cb);",
	"const url = URL.createObjectURL(blob); URL.revokeObjectURL(url);",
	"source.pipe(dest);",
	"function initCommandPalette() {}",
	"function initLazyHealthPopovers() {}",
	"function initLazyHealthPopovers() { document.addEventListener('toggle', open); }",
	"function initLazyHealthPopovers() { if (started) return; started=true; document.addEventListener('toggle', open); whenIdle(fetchAll); }",
	"class McpClient {}",
	"INDEX[name]=value"
])("requires cleanup for %s", (source) => {
	expect(resourceViolations("example.js", source)).toHaveLength(1);
});
it("recognizes resource cleanup", () => {
	expect(
		resourceViolations(
			"example.js",
			"const observer=new ResizeObserver(cb); observer.disconnect(); const url=URL.createObjectURL(blob); try { go(url); } finally { URL.revokeObjectURL(url); }"
		)
	).toEqual([]);
});

it("fails a test process that leaks EventEmitter listeners", async () => {
	const { spawnSync } = await import("node:child_process");
	const { execPath } = await import("node:process");
	const source = 'const e=new (require("node:events").EventEmitter)(); for(let n=0;n<11;n++) e.on("event",()=>{});';
	const result = spawnSync(execPath, ["--import", "./tools/fail-listener-leaks.mjs", "-e", source], {
		encoding: "utf8"
	});
	expect(result.status).toBe(1);
	expect(result.stderr).toMatch(/MaxListenersExceededWarning/);
});

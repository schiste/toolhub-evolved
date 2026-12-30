// SPDX-License-Identifier: GPL-3.0-or-later
import { it, expect } from "vitest";
import { viewResourceViolations } from "../../tools/check-view-resources.mjs";

const check = (body) => viewResourceViolations("demo.js", `function mount(signal) { ${body} }`);

it("requires a route lifetime for global listeners and matches removal by capture and identity", () => {
	expect(
		check(`
		document.addEventListener("toolhub:route-render-start", () => handle.stop());
		window.addEventListener("click", close, true);
		window.removeEventListener("click", close);
		document.addEventListener("keydown", () => close(), {once:true});
		document.removeEventListener("keydown", () => close());
	`)
	).toHaveLength(3);
	expect(
		check(`
		document.addEventListener("toolhub:route-render-start", dispose, {once:true});
		window.addEventListener("click", close, { capture: true });
		window.removeEventListener("click", close, true);
		document.addEventListener("keydown", close, {signal});
		element.addEventListener("click", close);
	`)
	).toEqual([]);
});

it("requires matching handles for view schedules and reuse for cache-busting retries", () => {
	const retry = `import(\`\${specifier}?retry=\${Date.now()}\`)`;
	expect(
		check(`
		requestAnimationFrame(() => setTimeout(run, 0));
		const id = requestIdleCallback(run);
		cancelIdleCallback(other);
		return ${retry};
	`)
	).toHaveLength(4);
	expect(
		check(`
		const id = requestAnimationFrame(run);
		signal.addEventListener("abort", () => cancelAnimationFrame(id));
		const cached = loads.get(specifier);
		if (!cached) loads.set(specifier, ${retry});
	`)
	).toEqual([]);
});

it("distinguishes guarded module listeners from callback registrations repeated on each mount", () => {
	const source = `
		let initialized = false;
		function cleanup() {}
		function init() {
			if (initialized) return;
			initialized = true;
			document.addEventListener("toolhub:route-render-start", cleanup);
		}
	`;
	expect(viewResourceViolations("demo.js", source)).toEqual([]);
	expect(viewResourceViolations("demo.js", source.replace("initialized = true;", ""))).toHaveLength(1);
	expect(check('document.addEventListener("click", close, { signal: undefined });')).toHaveLength(1);
});

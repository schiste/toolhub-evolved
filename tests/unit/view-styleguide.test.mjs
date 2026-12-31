// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import fs from "node:fs";
import { test, vi, beforeEach, afterEach } from "vitest";
import { legacyToolCardSnapshot } from "./tool-card-snapshot.mjs";

const SCRATCH =
	"/private/tmp/claude-501/-Users-christophehenner-Downloads-Wikimedia-striker-toolhub-demo/bad07c6e-1967-4490-8d44-3fe4ee515e59/scratchpad";
const BAKE = process.env.BAKE === "1";

const h = vi.hoisted(() => ({ forceGraph: vi.fn() }));

vi.mock("../../public_html/lib/organisms/force-graph.js", async (orig) => {
	const actual = await orig();
	return { ...actual, forceGraph: h.forceGraph };
});
vi.mock("../../public_html/lib/core/i18n.js", async (orig) => {
	const actual = await orig();
	return {
		...actual,
		updatedTimeTag: (iso, cls) => `<u|${iso ?? ""}|${cls ?? ""}>`,
		timeTag: (iso, cls, text) => `<t|${iso ?? ""}|${cls ?? ""}|${text ?? ""}>`
	};
});

const sg = await import("../../public_html/views/styleguide.js");

const S = {
	tok_color: `<div class="sg-token sg-token--color">
			<span class="sg-token__swatch" style="background: var(--color-surface)"></span>
			<span class="sg-token__meta"><code>--color-surface</code><span>v(backgroundColor)</span></span>
		</div><div class="sg-token sg-token--color">
			<span class="sg-token__swatch" style="background: var(--color-surface-muted)"></span>
			<span class="sg-token__meta"><code>--color-surface-muted</code><span>v(backgroundColor)</span></span>
		</div><div class="sg-token sg-token--color">
			<span class="sg-token__swatch" style="background: var(--color-surface-pattern)"></span>
			<span class="sg-token__meta"><code>--color-surface-pattern</code><span>v(backgroundColor)</span></span>
		</div><div class="sg-token sg-token--color">
			<span class="sg-token__swatch" style="background: var(--color-row-hover)"></span>
			<span class="sg-token__meta"><code>--color-row-hover</code><span>v(backgroundColor)</span></span>
		</div><div class="sg-token sg-token--color">
			<span class="sg-token__swatch" style="background: var(--color-overlay-modal)"></span>
			<span class="sg-token__meta"><code>--color-overlay-modal</code><span>v(backgroundColor)</span></span>
		</div><div class="sg-token sg-token--color">
			<span class="sg-token__swatch" style="background: var(--color-badge-neutral)"></span>
			<span class="sg-token__meta"><code>--color-badge-neutral</code><span>v(backgroundColor)</span></span>
		</div><div class="sg-token sg-token--color">
			<span class="sg-token__swatch" style="background: var(--color-border)"></span>
			<span class="sg-token__meta"><code>--color-border</code><span>v(backgroundColor)</span></span>
		</div><div class="sg-token sg-token--color">
			<span class="sg-token__swatch" style="background: var(--color-border-hover)"></span>
			<span class="sg-token__meta"><code>--color-border-hover</code><span>v(backgroundColor)</span></span>
		</div><div class="sg-token sg-token--color">
			<span class="sg-token__swatch" style="background: var(--color-border-accent)"></span>
			<span class="sg-token__meta"><code>--color-border-accent</code><span>v(backgroundColor)</span></span>
		</div><div class="sg-token sg-token--color">
			<span class="sg-token__swatch" style="background: var(--color-text)"></span>
			<span class="sg-token__meta"><code>--color-text</code><span>v(backgroundColor)</span></span>
		</div><div class="sg-token sg-token--color">
			<span class="sg-token__swatch" style="background: var(--color-text-secondary)"></span>
			<span class="sg-token__meta"><code>--color-text-secondary</code><span>v(backgroundColor)</span></span>
		</div><div class="sg-token sg-token--color">
			<span class="sg-token__swatch" style="background: var(--color-text-muted)"></span>
			<span class="sg-token__meta"><code>--color-text-muted</code><span>v(backgroundColor)</span></span>
		</div><div class="sg-token sg-token--color">
			<span class="sg-token__swatch" style="background: var(--color-progressive)"></span>
			<span class="sg-token__meta"><code>--color-progressive</code><span>v(backgroundColor)</span></span>
		</div><div class="sg-token sg-token--color">
			<span class="sg-token__swatch" style="background: var(--color-progressive-hover)"></span>
			<span class="sg-token__meta"><code>--color-progressive-hover</code><span>v(backgroundColor)</span></span>
		</div><div class="sg-token sg-token--color">
			<span class="sg-token__swatch" style="background: var(--color-progressive-subtle)"></span>
			<span class="sg-token__meta"><code>--color-progressive-subtle</code><span>v(backgroundColor)</span></span>
		</div><div class="sg-token sg-token--color">
			<span class="sg-token__swatch" style="background: var(--color-interactive-subtle)"></span>
			<span class="sg-token__meta"><code>--color-interactive-subtle</code><span>v(backgroundColor)</span></span>
		</div><div class="sg-token sg-token--color">
			<span class="sg-token__swatch" style="background: var(--color-hero-tint)"></span>
			<span class="sg-token__meta"><code>--color-hero-tint</code><span>v(backgroundColor)</span></span>
		</div><div class="sg-token sg-token--color">
			<span class="sg-token__swatch" style="background: var(--color-favorite)"></span>
			<span class="sg-token__meta"><code>--color-favorite</code><span>v(backgroundColor)</span></span>
		</div><div class="sg-token sg-token--color">
			<span class="sg-token__swatch" style="background: var(--color-success)"></span>
			<span class="sg-token__meta"><code>--color-success</code><span>v(backgroundColor)</span></span>
		</div><div class="sg-token sg-token--color">
			<span class="sg-token__swatch" style="background: var(--color-success-subtle)"></span>
			<span class="sg-token__meta"><code>--color-success-subtle</code><span>v(backgroundColor)</span></span>
		</div><div class="sg-token sg-token--color">
			<span class="sg-token__swatch" style="background: var(--color-destructive)"></span>
			<span class="sg-token__meta"><code>--color-destructive</code><span>v(backgroundColor)</span></span>
		</div><div class="sg-token sg-token--color">
			<span class="sg-token__swatch" style="background: var(--color-destructive-subtle)"></span>
			<span class="sg-token__meta"><code>--color-destructive-subtle</code><span>v(backgroundColor)</span></span>
		</div><div class="sg-token sg-token--color">
			<span class="sg-token__swatch" style="background: var(--color-warning)"></span>
			<span class="sg-token__meta"><code>--color-warning</code><span>v(backgroundColor)</span></span>
		</div><div class="sg-token sg-token--color">
			<span class="sg-token__swatch" style="background: var(--color-warning-subtle)"></span>
			<span class="sg-token__meta"><code>--color-warning-subtle</code><span>v(backgroundColor)</span></span>
		</div><div class="sg-token sg-token--color">
			<span class="sg-token__swatch" style="background: var(--color-warning-text)"></span>
			<span class="sg-token__meta"><code>--color-warning-text</code><span>v(backgroundColor)</span></span>
		</div>`,
	tok_layout: `<div class="sg-space-row sg-layout-row">
			<div class="sg-space-row__bar sg-space-row__bar--layout"><span style="width: min(100%, var(--container-wide))"></span></div>
			<div class="sg-space-row__meta"><code>--container-wide</code><span>v(maxWidth)</span></div>
		</div>`,
	tok_radius: `<div class="sg-token">
			<span class="sg-radius-box" style="border-radius: var(--radius-sm)"></span>
			<span class="sg-token__meta"><code>--radius-sm</code><span>v(borderRadius)</span></span>
		</div><div class="sg-token">
			<span class="sg-radius-box" style="border-radius: var(--radius-md)"></span>
			<span class="sg-token__meta"><code>--radius-md</code><span>v(borderRadius)</span></span>
		</div><div class="sg-token">
			<span class="sg-radius-box" style="border-radius: var(--radius-lg)"></span>
			<span class="sg-token__meta"><code>--radius-lg</code><span>v(borderRadius)</span></span>
		</div><div class="sg-token">
			<span class="sg-radius-box" style="border-radius: var(--radius-pill)"></span>
			<span class="sg-token__meta"><code>--radius-pill</code><span>v(borderRadius)</span></span>
		</div>`,
	tok_shadow: `<div class="sg-token">
			<span class="sg-shadow-box" style="box-shadow: var(--shadow)"></span>
			<span class="sg-token__meta"><code>--shadow</code><span>v(boxShadow)</span></span>
		</div><div class="sg-token">
			<span class="sg-shadow-box" style="box-shadow: var(--shadow-hover)"></span>
			<span class="sg-token__meta"><code>--shadow-hover</code><span>v(boxShadow)</span></span>
		</div><div class="sg-token">
			<span class="sg-shadow-box" style="box-shadow: var(--shadow-popover)"></span>
			<span class="sg-token__meta"><code>--shadow-popover</code><span>v(boxShadow)</span></span>
		</div><div class="sg-token">
			<span class="sg-shadow-box" style="box-shadow: var(--shadow-modal)"></span>
			<span class="sg-token__meta"><code>--shadow-modal</code><span>v(boxShadow)</span></span>
		</div><div class="sg-token">
			<span class="sg-shadow-box" style="box-shadow: var(--shadow-sm)"></span>
			<span class="sg-token__meta"><code>--shadow-sm</code><span>v(boxShadow)</span></span>
		</div>`,
	tok_space: `<div class="sg-space-row">
			<div class="sg-space-row__bar"><span style="width: var(--space-0)"></span></div>
			<div class="sg-space-row__meta"><code>--space-0</code><span>v(width)</span></div>
		</div><div class="sg-space-row">
			<div class="sg-space-row__bar"><span style="width: var(--space-1)"></span></div>
			<div class="sg-space-row__meta"><code>--space-1</code><span>v(width)</span></div>
		</div><div class="sg-space-row">
			<div class="sg-space-row__bar"><span style="width: var(--space-2)"></span></div>
			<div class="sg-space-row__meta"><code>--space-2</code><span>v(width)</span></div>
		</div><div class="sg-space-row">
			<div class="sg-space-row__bar"><span style="width: var(--space-3)"></span></div>
			<div class="sg-space-row__meta"><code>--space-3</code><span>v(width)</span></div>
		</div><div class="sg-space-row">
			<div class="sg-space-row__bar"><span style="width: var(--space-4)"></span></div>
			<div class="sg-space-row__meta"><code>--space-4</code><span>v(width)</span></div>
		</div><div class="sg-space-row">
			<div class="sg-space-row__bar"><span style="width: var(--space-5)"></span></div>
			<div class="sg-space-row__meta"><code>--space-5</code><span>v(width)</span></div>
		</div><div class="sg-space-row">
			<div class="sg-space-row__bar"><span style="width: var(--space-6)"></span></div>
			<div class="sg-space-row__meta"><code>--space-6</code><span>v(width)</span></div>
		</div><div class="sg-space-row">
			<div class="sg-space-row__bar"><span style="width: var(--space-7)"></span></div>
			<div class="sg-space-row__meta"><code>--space-7</code><span>v(width)</span></div>
		</div><div class="sg-space-row">
			<div class="sg-space-row__bar"><span style="width: var(--space-8)"></span></div>
			<div class="sg-space-row__meta"><code>--space-8</code><span>v(width)</span></div>
		</div>`,
	tok_type: `<div class="sg-type-row">
			<div class="sg-type-row__specimen" style="font-size: var(--fs-micro)">Toolhub Aa 123</div>
			<div class="sg-type-row__meta"><code>--fs-micro</code><span>v(fontSize)</span></div>
		</div><div class="sg-type-row">
			<div class="sg-type-row__specimen" style="font-size: var(--fs-small)">Toolhub Aa 123</div>
			<div class="sg-type-row__meta"><code>--fs-small</code><span>v(fontSize)</span></div>
		</div><div class="sg-type-row">
			<div class="sg-type-row__specimen" style="font-size: var(--fs-caption)">Toolhub Aa 123</div>
			<div class="sg-type-row__meta"><code>--fs-caption</code><span>v(fontSize)</span></div>
		</div><div class="sg-type-row">
			<div class="sg-type-row__specimen" style="font-size: var(--fs-body)">Toolhub Aa 123</div>
			<div class="sg-type-row__meta"><code>--fs-body</code><span>v(fontSize)</span></div>
		</div><div class="sg-type-row">
			<div class="sg-type-row__specimen" style="font-size: var(--fs-subtitle)">Toolhub Aa 123</div>
			<div class="sg-type-row__meta"><code>--fs-subtitle</code><span>v(fontSize)</span></div>
		</div><div class="sg-type-row">
			<div class="sg-type-row__specimen" style="font-size: var(--fs-title)">Toolhub Aa 123</div>
			<div class="sg-type-row__meta"><code>--fs-title</code><span>v(fontSize)</span></div>
		</div><div class="sg-type-row">
			<div class="sg-type-row__specimen" style="font-size: var(--fs-headline)">Toolhub Aa 123</div>
			<div class="sg-type-row__meta"><code>--fs-headline</code><span>v(fontSize)</span></div>
		</div><div class="sg-type-row">
			<div class="sg-type-row__specimen" style="font-size: var(--fs-display)">Toolhub Aa 123</div>
			<div class="sg-type-row__meta"><code>--fs-display</code><span>v(fontSize)</span></div>
		</div>`,
	tok_wmf: `<div class="sg-token sg-token--color">
			<span class="sg-token__swatch" style="background: var(--wmf-white)"></span>
			<span class="sg-token__meta"><code>--wmf-white</code><span>v(backgroundColor)</span></span>
		</div><div class="sg-token sg-token--color">
			<span class="sg-token__swatch" style="background: var(--wmf-green-aaa)"></span>
			<span class="sg-token__meta"><code>--wmf-green-aaa</code><span>v(backgroundColor)</span></span>
		</div><div class="sg-token sg-token--color">
			<span class="sg-token__swatch" style="background: var(--wmf-blue-aaa)"></span>
			<span class="sg-token__meta"><code>--wmf-blue-aaa</code><span>v(backgroundColor)</span></span>
		</div><div class="sg-token sg-token--color">
			<span class="sg-token__swatch" style="background: var(--wmf-red-aaa)"></span>
			<span class="sg-token__meta"><code>--wmf-red-aaa</code><span>v(backgroundColor)</span></span>
		</div><div class="sg-token sg-token--color">
			<span class="sg-token__swatch" style="background: var(--wmf-orange)"></span>
			<span class="sg-token__meta"><code>--wmf-orange</code><span>v(backgroundColor)</span></span>
		</div><div class="sg-token sg-token--color">
			<span class="sg-token__swatch" style="background: var(--wmf-yellow)"></span>
			<span class="sg-token__meta"><code>--wmf-yellow</code><span>v(backgroundColor)</span></span>
		</div><div class="sg-token sg-token--color">
			<span class="sg-token__swatch" style="background: var(--wmf-purple)"></span>
			<span class="sg-token__meta"><code>--wmf-purple</code><span>v(backgroundColor)</span></span>
		</div><div class="sg-token sg-token--color">
			<span class="sg-token__swatch" style="background: var(--wmf-red-light)"></span>
			<span class="sg-token__meta"><code>--wmf-red-light</code><span>v(backgroundColor)</span></span>
		</div><div class="sg-token sg-token--color">
			<span class="sg-token__swatch" style="background: var(--wmf-orange-light)"></span>
			<span class="sg-token__meta"><code>--wmf-orange-light</code><span>v(backgroundColor)</span></span>
		</div><div class="sg-token sg-token--color">
			<span class="sg-token__swatch" style="background: var(--wmf-green-light)"></span>
			<span class="sg-token__meta"><code>--wmf-green-light</code><span>v(backgroundColor)</span></span>
		</div>`
};

function expect(name, actual) {
	const comparable = legacyToolCardSnapshot(actual);
	if (BAKE) {
		fs.writeFileSync(`${SCRATCH}/styleguide__${name}.txt`, comparable);
		return;
	}
	assert.equal(comparable, S[name], name);
}

// resolveToken reads CSS custom properties first and falls back to
// getComputedStyle(root)[cssProp]; happy-dom returns "" for every custom
// property, so this keeps the per-family `prop` argument observable.
const realGetComputedStyle = globalThis.getComputedStyle;
const styleSheetsDescriptor = Object.getOwnPropertyDescriptor(document, "styleSheets");

beforeEach(() => {
	localStorage.clear();
	document.body.innerHTML = "";
	h.forceGraph.mockReset();
	globalThis.getComputedStyle = () =>
		new Proxy({}, { get: (_t, p) => (p === "getPropertyValue" ? () => "" : `v(${String(p)})`) });
});

afterEach(() => {
	globalThis.getComputedStyle = realGetComputedStyle;
	if (styleSheetsDescriptor) Object.defineProperty(document, "styleSheets", styleSheetsDescriptor);
	else delete document.styleSheets;
});

test("viewStyleguide renders the full page", () => {
	const r = sg.viewStyleguide();
	assert.equal(r.title, "Design system — Toolhub");
	assert.ok(r.html.includes('<h1 class="page__title">Design system</h1>'));
	assert.ok(r.html.includes('id="sg-atoms"'));
	assert.ok(r.html.includes('id="sg-organisms"'));
	assert.ok(r.html.includes("<code>statusBadge(deprecated)</code>"));
	assert.ok(r.html.includes("<code>listCard(list)</code>"));
	assert.ok(r.html.includes("Saved locally"));
	assert.ok(!r.html.includes("healthBadge(tool)"));
	assert.ok(!r.html.includes("popularityBadge(tool)"));
	assert.ok(!r.html.includes("thanksBlock(tool)"));
	assert.ok(!r.html.includes("usageBlock(tool)"));
	assert.ok(!r.html.includes("thanks__agg"));
	assert.ok(!r.html.includes("views experimental"));
});

test("viewStyleguide output is deterministic", () => {
	assert.equal(sg.viewStyleguide().html, sg.viewStyleguide().html);
});

/* ---------------- mount ---------------- */

function mountStyleguide() {
	const r = sg.viewStyleguide();
	document.body.innerHTML = r.html;
	r.mount();
	return r;
}

test("mount renders all token galleries", () => {
	mountStyleguide();
	expect("tok_color", document.querySelector("#sg-color-tokens").innerHTML);
	expect("tok_wmf", document.querySelector("#sg-wmf-tokens").innerHTML);
	expect("tok_type", document.querySelector("#sg-type-tokens").innerHTML);
	expect("tok_radius", document.querySelector("#sg-radius-tokens").innerHTML);
	expect("tok_shadow", document.querySelector("#sg-shadow-tokens").innerHTML);
	expect("tok_space", document.querySelector("#sg-space-tokens").innerHTML);
	expect("tok_layout", document.querySelector("#sg-layout-tokens").innerHTML);
});

test("mount builds the example force graph with the exact fixture data", () => {
	h.forceGraph.mockReturnValue({ handle: 1 });
	mountStyleguide();
	assert.equal(h.forceGraph.mock.calls.length, 1);
	const [target, graph, opts] = h.forceGraph.mock.calls[0];
	assert.equal(target.id, "sg-force-graph");
	assert.deepEqual(opts, { height: 220 });
	assert.deepEqual(graph, {
		communityMeta: [
			{ id: 0, label: "commons", size: 3 },
			{ id: 1, label: "wikidata", size: 3 }
		],
		nodes: [
			{ id: "upload", title: "Commons Upload", community: 0, weight: 8, fits: true },
			{ id: "pattypan", title: "Pattypan", community: 0, weight: 6 },
			{ id: "map", title: "WLM Map", community: 0, weight: 5 },
			{ id: "query", title: "Query Helper", community: 1, weight: 7 },
			{ id: "reconcile", title: "Reconcile Tool", community: 1, weight: 5 },
			{ id: "citations", title: "Citation Helper", community: 1, weight: 4 }
		],
		edges: [
			{ source: "upload", target: "pattypan", weight: 0.82 },
			{ source: "upload", target: "map", weight: 0.68 },
			{ source: "pattypan", target: "map", weight: 0.55 },
			{ source: "query", target: "reconcile", weight: 0.78 },
			{ source: "query", target: "citations", weight: 0.52 },
			{ source: "map", target: "query", weight: 0.22 }
		]
	});
	assert.deepEqual(target.forceGraphHandle, { handle: 1 });
});

test("viewStyleguide seeds the fixture tools into INDEX", async () => {
	const { INDEX } = await import("../../public_html/lib/core/api.js");
	delete INDEX["styleguide-citation-helper"];
	sg.viewStyleguide();
	assert.ok(INDEX["styleguide-citation-helper"], "fixture tool seeded into INDEX");
	assert.equal(INDEX["styleguide-citation-helper"].title, "Citation Helper");
});

test("mount discovers custom properties from stylesheets (visitRules)", () => {
	// happy-dom's CSSStyleDeclaration is not iterable, so feed fake, iterable rules
	// (a top-level style rule + a nested @media-style rule) to exercise visitRules.
	Object.defineProperty(document, "styleSheets", {
		configurable: true,
		value: [
			{
				cssRules: [
					{ style: ["--color-from-sheet", "--other-ignored", "--color-surface"] },
					{ cssRules: [{ style: ["--color-nested"] }] },
					// processed after the at-rule: `if (!rule.style) return` must let the
					// nested rule fall through without aborting this later style rule.
					{ style: ["--color-after-nested"] }
				]
			}
		]
	});
	mountStyleguide();
	const colorHTML = document.querySelector("#sg-color-tokens").innerHTML;
	assert.ok(colorHTML.includes("--color-from-sheet"), "top-level rule property discovered");
	assert.ok(colorHTML.includes("--color-nested"), "nested rule property discovered (recursion)");
	assert.ok(colorHTML.includes("--color-after-nested"), "rule after the at-rule still processed");
	assert.ok(!colorHTML.includes("--other-ignored"), "non-matching prefix excluded");
	// --color-surface is in both the sheet and the fallback list → must appear once
	assert.equal(colorHTML.split("--color-surface<").length - 1, 1, "deduplicated across sheet + fallback");
	// every OTHER gallery uses a different prefix, so the --color-* sheet props must
	// NOT leak into them (this pins each token family's prefix)
	for (const id of [
		"#sg-wmf-tokens",
		"#sg-type-tokens",
		"#sg-radius-tokens",
		"#sg-shadow-tokens",
		"#sg-space-tokens",
		"#sg-layout-tokens"
	]) {
		assert.ok(!document.querySelector(id).innerHTML.includes("--color-from-sheet"), `${id} keeps its own prefix`);
	}
});

test("mount uses capture phase so demo widgets never see the intercepted events", () => {
	mountStyleguide();
	const toolEl = document.querySelector("[data-tool]");
	let toolHandlerRan = false;
	toolEl.addEventListener("click", () => {
		toolHandlerRan = true;
	});
	toolEl.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
	assert.equal(toolHandlerRan, false, "capture-phase stopPropagation blocks the element's own click handler");

	let keyHandlerRan = false;
	toolEl.addEventListener("keydown", () => {
		keyHandlerRan = true;
	});
	toolEl.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
	assert.equal(keyHandlerRan, false, "capture-phase stopPropagation blocks the element's own keydown handler");
});

test("mount: capture phase blocks an example form's own submit handler", () => {
	mountStyleguide();
	const form = document.querySelector(".sg-example form");
	let formHandlerRan = false;
	form.addEventListener("submit", () => {
		formHandlerRan = true;
	});
	form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
	assert.equal(formHandlerRan, false, "capture-phase stopPropagation blocks the form's own submit handler");
});

test("mount: a submit OUTSIDE any example is not intercepted", () => {
	mountStyleguide();
	const page = document.querySelector(".sg-page");
	const form = document.createElement("form");
	page.appendChild(form); // inside .sg-page but not inside a .sg-example
	const ev = new Event("submit", { bubbles: true, cancelable: true });
	form.dispatchEvent(ev);
	assert.equal(ev.defaultPrevented, false, "submit outside an example is left alone");
});

test("mount intercepts clicks on interactive demo elements", () => {
	mountStyleguide();
	const toolEl = document.querySelector("[data-tool]");
	const ev = new MouseEvent("click", { bubbles: true, cancelable: true });
	toolEl.dispatchEvent(ev);
	assert.equal(ev.defaultPrevented, true, "data-tool click is prevented");
});

test("mount does not intercept clicks on inert elements", () => {
	mountStyleguide();
	const inert = document.querySelector(".sg-section__title");
	const ev = new MouseEvent("click", { bubbles: true, cancelable: true });
	inert.dispatchEvent(ev);
	assert.equal(ev.defaultPrevented, false, "non-interactive click is not prevented");
});

test("mount intercepts Enter and Space on data-tool, but not other keys", () => {
	mountStyleguide();
	const toolEl = document.querySelector("[data-tool]");
	for (const key of ["Enter", " "]) {
		const ev = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
		toolEl.dispatchEvent(ev);
		assert.equal(ev.defaultPrevented, true, `${key} prevented`);
	}
	const other = new KeyboardEvent("keydown", { key: "a", bubbles: true, cancelable: true });
	toolEl.dispatchEvent(other);
	assert.equal(other.defaultPrevented, false, "other key not prevented");
});

test("mount intercepts form submits inside an example", () => {
	mountStyleguide();
	const form = document.querySelector(".sg-example form");
	const ev = new Event("submit", { bubbles: true, cancelable: true });
	form.dispatchEvent(ev);
	assert.equal(ev.defaultPrevented, true, "example form submit prevented");
});

test("mount is a no-op (no throw) when the styleguide page is absent", () => {
	document.body.innerHTML = "";
	const r = sg.viewStyleguide();
	// render nothing into the DOM, then call mount — the `if (!page) return` guard must hold
	assert.doesNotThrow(() => r.mount());
	assert.equal(h.forceGraph.mock.calls.length, 0, "no force graph without the page");
});

test("stale styleguide frames cannot hydrate the replacement page", () => {
	const agent = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Browser");
	const frames = [];
	const cancel = vi.fn();
	vi.stubGlobal("requestAnimationFrame", (callback) => frames.push(callback));
	vi.stubGlobal("cancelAnimationFrame", cancel);
	const style = document.createElement("link");
	style.dataset.routeStyle = "styleguide";
	document.head.append(style);
	try {
		const view = mountStyleguide();
		frames[0]();
		document.dispatchEvent(new Event("toolhub:route-render-start"));
		assert.deepEqual(cancel.mock.calls, [[2]]);
		document.body.innerHTML = view.html;
		frames[1]();
		assert.equal(h.forceGraph.mock.calls.length, 0);
	} finally {
		agent.mockRestore();
		vi.unstubAllGlobals();
		style.remove();
	}
});

test("gallery hydration reads each sheet and the live declaration once before rendering", () => {
	const view = sg.viewStyleguide();
	document.body.innerHTML = view.html;
	const color = document.querySelector("#sg-color-tokens");
	const readSheet = vi.fn(() => [{ style: ["--color-first", "--space-1", "--color-second", "--color-first"] }]);
	const sheet = Object.defineProperty({}, "cssRules", { get: readSheet });
	Object.defineProperty(document, "styleSheets", { configurable: true, value: [sheet] });
	const readValue = vi.fn((name) => {
		assert.equal(color.childElementCount, 0, "gallery writes must follow the final value read");
		return name === "--space-1" ? " 12px " : "";
	});
	globalThis.getComputedStyle = vi.fn(() => ({ getPropertyValue: readValue }));
	view.mount();
	assert.equal(readSheet.mock.calls.length, 1);
	assert.equal(globalThis.getComputedStyle.mock.calls.length, 1);
	assert.equal(readValue.mock.calls.filter(([name]) => name === "--space-1").length, 1);
	assert.deepEqual(
		[...color.querySelectorAll("code")].slice(0, 3).map((el) => el.textContent),
		["--color-first", "--color-second", "--color-surface"]
	);
	assert.match(document.querySelector("#sg-space-tokens").textContent, /12px/);
});

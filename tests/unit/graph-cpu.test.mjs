// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";
import { graphCpuViolations } from "../../tools/check-graph-cpu.mjs";
import { forceGraph } from "../../public_html/lib/organisms/force-graph.js";
import { simulate } from "../../public_html/lib/workers/graph-layout-worker.js";

test("the graph gate distinguishes frame and tick costs from one-time setup", () => {
	for (const source of [
		"function draw(){ edges.filter(ok); }",
		"const drawGroups = () => (data.groupMeta || []).find(match)",
		"function draw(){ new Set(nodes.map(id)); }",
		"function findNode(){ visibleNodes(); }",
		"function draw(){ colors = buildColors(data, opts); }",
		"function step(){ for(const edge of edges) Number(edge.weight); }",
		"function step(){ prepareAttraction(nodes, groups); }",
		"function simulate(){ for(let i=0;i<ticks;i++) rows.forEach(row=>Math.log(row.size)); }",
		"function applyGroupAttraction(node){ for(const group of node.groupValues) pull(group); }"
	]) {
		assert.match(graphCpuViolations("graph.js", source)[0], /^graph\.js:1 /);
	}
	assert.deepEqual(
		graphCpuViolations(
			"graph.js",
			`
			const visible = nodes.filter(ok);
			function draw() { /* colors = buildColors() */ for (const n of visible) paint(n, "list.find()"); }
			function drawGroups() { labels.get(id); }
			function simulate() { const weights = edges.map(e => e.weight); for(;;) apply(weights); }
		`
		),
		[]
	);
});

let handle;
afterEach(() => {
	handle?.stop();
	document.body.replaceChildren();
	document.documentElement.removeAttribute("data-theme");
	document.documentElement.style.cssText = "";
	vi.restoreAllMocks();
});

function mount(data, reduced = true) {
	const labels = [];
	const edges = [];
	const fills = [];
	const boxes = [];
	const ctx = {
		clearRect() {
			labels.length = 0;
			edges.length = 0;
			fills.length = 0;
			boxes.length = 0;
		},
		fillText(text) {
			labels.push(text);
		},
		fill() {
			fills.push([this.fillStyle, this.globalAlpha]);
		},
		lineTo(x, y) {
			edges.push([x, y, this.globalAlpha]);
		},
		setTransform() {},
		fillRect() {},
		strokeRect(...box) {
			boxes.push(box);
		},
		beginPath() {},
		arc() {},
		moveTo() {},
		stroke() {}
	};
	vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx);
	vi.spyOn(window, "matchMedia").mockReturnValue({ matches: reduced });
	const graph = document.createElement("section");
	graph.className = "graph";
	graph.innerHTML =
		'<div></div><span data-graph-zoom aria-live="polite"></span><span data-graph-filter-count></span>';
	document.body.append(graph);
	const container = graph.firstChild;
	Object.defineProperty(container, "clientWidth", { configurable: true, value: 720 });
	handle = forceGraph(container, data);
	const canvas = graph.querySelector("canvas");
	function mouse(type, x, y) {
		canvas.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y }));
	}
	return {
		canvas,
		container,
		labels,
		edges,
		fills,
		boxes,
		mouse,
		tip: graph.querySelector(".graph__tip"),
		zoom: graph.querySelector("[data-graph-zoom]"),
		count: graph.querySelector("[data-graph-filter-count]")
	};
}

test("filters retain reverse hit order, active paint order and live positions without per-paint scans", () => {
	const projects = ["wiki"];
	const includes = vi.spyOn(projects, "includes");
	const groupMeta = [
		{ id: 1, label: "First", size: 4 },
		{ id: "1", label: "Duplicate", size: 3 }
	];
	const find = vi.spyOn(groupMeta, "find");
	const { labels, edges, fills, boxes, mouse, tip, count, zoom, canvas } = mount({
		layout: "clustered",
		groupMeta,
		nodes: [
			{ id: "A", group: 1, x: 80, y: 40, projects, languages: ["en"] },
			{ id: "B", group: 1, x: 80, y: 40, projects },
			{ id: "C", group: 1, x: 200, y: 90, projects },
			{ id: "D", group: 1, x: 100, y: 80, projects: ["else"] }
		],
		edges: [
			{ source: "C", target: "B" },
			{ source: "A", target: "D" }
		]
	});
	assert.deepEqual(labels, ["First (4)", "A", "B", "C", "D"]);
	mouse("mousemove", 80, 40);
	assert.equal(tip.textContent, "B");
	assert.deepEqual(labels, ["First (4)", "A", "D", "B", "C"]);
	assert.deepEqual(
		fills.map(([, alpha]) => alpha),
		[0.16, 0.16, 1, 1]
	);
	assert.deepEqual(edges, [
		[80, 40, 0.48],
		[100, 80, 0.06]
	]);
	const tipText = tip.firstChild;
	const zoomText = zoom.firstChild;
	handle.setFilters({ projects: "wiki" });
	const countText = count.firstChild;
	handle.setFilters({ projects: "wiki" });
	mouse("mousemove", 81, 41);
	mouse("mousedown", 81, 41);
	mouse("mousemove", 250, 140);
	mouse("mouseup", 250, 140);
	assert.deepEqual(edges, [[250, 140, 0.48]]);
	assert.deepEqual(boxes, [[62, 16, 206, 142]]);
	assert.ok(tip.firstChild === tipText);
	canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
	assert.ok(zoom.firstChild === zoomText);
	assert.ok(count.firstChild === countText);
	assert.equal(find.mock.calls.length, 0);
	assert.ok(includes.mock.calls.length <= 4);
	handle.setFilters({ languages: "en" });
	assert.equal(tip.hidden, true);
	assert.deepEqual(labels, ["First (4)", "A"]);
	assert.deepEqual(edges, []);
	assert.deepEqual(boxes, [[20, 16, 36, 42]]);
	handle.setFilters();
	assert.deepEqual(labels, ["First (4)", "A", "B", "C", "D"]);
	assert.deepEqual(edges, [
		[208, 140, 0.22],
		[58, 80, 0.22]
	]);
});

test("animation reuses one style read and one filter pass across all frames", () => {
	const projects = ["wiki"];
	const includes = vi.spyOn(projects, "includes");
	const styles = vi.spyOn(globalThis, "getComputedStyle");
	let frame;
	vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((fn) => {
		frame = fn;
		return 1;
	});
	const { fills } = mount({ nodes: [{ id: "A", projects }] }, false);
	handle.setFilters({ projects: "wiki" });
	for (let i = 0; i < 400; i++) frame();
	assert.equal(fills.length, 1);
	assert.equal(includes.mock.calls.length, 1);
	assert.equal(styles.mock.calls.length, 1);
});

test("settled graphs refresh on theme change or explicit redraw and stop observing on release", async () => {
	const root = document.documentElement;
	const styles = vi.spyOn(globalThis, "getComputedStyle");
	root.style.setProperty("--wmf-blue-aaa", "blue");
	const { fills } = mount({ nodes: [{ id: "A" }] });
	assert.deepEqual(fills, [["blue", 1]]);
	root.style.setProperty("--wmf-blue-aaa", "red");
	root.setAttribute("data-theme", "dark");
	await new Promise((resolve) => {
		setTimeout(resolve, 0);
	});
	assert.deepEqual(fills, [["red", 1]]);
	root.style.setProperty("--wmf-blue-aaa", "gold");
	handle.redraw();
	assert.deepEqual(fills, [["gold", 1]]);
	assert.equal(styles.mock.calls.length, 3);
	handle.stop();
	root.setAttribute("data-theme", "light");
	await new Promise((resolve) => {
		setTimeout(resolve, 0);
	});
	assert.equal(styles.mock.calls.length, 3);
});

const facets = {
	nodes: [
		{ id: "a", x: 60, y: 45, groupValues: [1, 2, 1, "other", "missing"] },
		{ id: "b", x: 90, y: 100, groupValues: ["2"] },
		{ id: "p", x: 80, y: 200, pinned: true }
	],
	groupMeta: [{ id: 1, size: 2 }, { id: "2", size: 5 }, { id: "other" }],
	groupBy: "project",
	edges: [
		{ source: 0, target: 1, weight: 1.75 },
		{ source: 1, target: 2, weight: -4 },
		{ source: 0, target: 2, weight: 0.38 }
	]
};

test("worker preserves duplicate memberships, pins and clamped weights with one preparation per layout", () => {
	const log = vi.spyOn(Math, "log");
	const weight = vi.fn(() => 1.75);
	const edges = [
		{
			source: 0,
			target: 1,
			get weight() {
				return weight();
			}
		},
		...facets.edges.slice(1)
	];
	const positions = simulate({ ...facets, edges, ticks: 7 });
	assert.deepEqual(positions, [
		{ x: 100.10311645246304, y: 85.72340598181222 },
		{ x: 104.67327084249675, y: 112.8493095362663 },
		{ x: 80, y: 200 }
	]);
	assert.equal(weight.mock.calls.length, 1);
	assert.ok(log.mock.calls.length <= 4);
});

test("main-thread layout updates anchors on resize without repeating membership work every tick", () => {
	const log = vi.spyOn(Math, "log");
	const edges = facets.edges.map(({ source, target, weight }) => ({
		source: facets.nodes[source].id,
		target: facets.nodes[target].id,
		weight
	}));
	const { container } = mount({ ...facets, edges });
	assert.deepEqual(handle.positions(), {
		a: { x: 227.33859307254775, y: 207.55313458982366 },
		b: { x: 196.35728561065744, y: 247.68424177461782 },
		p: { x: 80, y: 200 }
	});
	Object.defineProperty(container, "clientWidth", { value: 520 });
	window.dispatchEvent(new Event("resize"));
	assert.deepEqual(handle.positions(), {
		a: { x: 185.0960969885748, y: 212.89341271951565 },
		b: { x: 148.51757075881048, y: 250.41254604517684 },
		p: { x: 57.77777777777777, y: 200 }
	});
	assert.ok(log.mock.calls.length <= 8);
});

// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { cpuUsage } from "node:process";
import { test, vi } from "vitest";
import { simulate } from "../../public_html/lib/workers/graph-layout-worker.js";

// CPU time measures the layout cost when the test host is shared. Keep the
// runner timeout separate so time spent waiting for a CPU cannot set that budget.
// Stryker adds bookkeeping to simulate, so its dry run checks layout correctness.
const INSTRUMENTED = import.meta.url.includes("/.stryker-tmp/sandbox-");
const CPU_BUDGET_MS = 5_000;
const TEST_TIMEOUT_MS = 60_000;

function seededNodes(count) {
	return Array.from({ length: count }, (_, index) => {
		const angle = (index / count) * Math.PI * 2;
		return {
			x: 360 + Math.cos(angle) * (80 + (index % 17) * 5),
			y: 240 + Math.sin(angle) * (80 + (index % 17) * 5),
			groupValues: [index % 2]
		};
	});
}

function distance(a, b) {
	return Math.hypot(a.x - b.x, a.y - b.y);
}

test("worker layout is deterministic and pulls shared facets together", () => {
	const nodes = seededNodes(6);
	nodes[0].groupValues = [0];
	nodes[1].groupValues = [1];
	nodes[2].groupValues = [0];
	nodes[3].groupValues = [1];
	nodes[4].groupValues = [0, 1];
	nodes[5].groupValues = [];
	const payload = {
		width: 720,
		height: 480,
		nodes,
		edges: [],
		groupBy: "project",
		groupMeta: [
			{ id: 0, size: 3 },
			{ id: 1, size: 3 },
			{ id: "other", size: 1 }
		],
		ticks: 200
	};

	const first = simulate(payload);
	const second = simulate(payload);
	const within = (distance(first[0], first[2]) + distance(first[1], first[3])) / 2;
	const across = (distance(first[0], first[1]) + distance(first[2], first[3])) / 2;
	const midpoint = (first[0].x + first[1].x + first[2].x + first[3].x) / 4;

	assert.deepEqual(first, second);
	assert.ok(within < across);
	assert.ok(Math.abs(first[4].x - midpoint) < across / 2);
	assert.notDeepEqual(first[5], first[4]);
});

test(
	"Barnes-Hut layout keeps a 2,000-node overview within its CPU budget",
	() => {
		const nodes = seededNodes(2000);
		const started = cpuUsage();
		const positions = simulate({
			width: 1200,
			height: 800,
			nodes,
			edges: [],
			groupBy: "project",
			groupMeta: [
				{ id: 0, size: 1000 },
				{ id: 1, size: 1000 }
			],
			ticks: 40
		});
		const { user, system } = cpuUsage(started);
		const elapsed = (user + system) / 1000;

		assert.equal(positions.length, nodes.length);
		assert.ok(positions.every((point) => Number.isFinite(point.x) && Number.isFinite(point.y)));
		if (!INSTRUMENTED) {
			assert.ok(elapsed < CPU_BUDGET_MS, `2,000-node worker layout used ${Math.round(elapsed)}ms CPU`);
		}
	},
	TEST_TIMEOUT_MS
);

test("worker messages keep the request ID and emit one finite position per node", () => {
	const post = vi.spyOn(self, "postMessage").mockImplementation(() => {});
	try {
		const payload = {
			requestId: "render-3",
			nodes: seededNodes(2),
			groupBy: "project",
			groupMeta: [{ id: 0, size: 2 }, { id: "other" }],
			edges: [{ source: 0, target: 1, weight: 0.6 }],
			ticks: 1
		};
		self.onmessage({ data: payload });
		assert.deepEqual(post.mock.calls, [[{ requestId: "render-3", positions: simulate(payload) }]]);
	} finally {
		post.mockRestore();
	}
});

test("worker rejects malformed layout requests before simulation", () => {
	const post = vi.spyOn(self, "postMessage").mockImplementation(() => {});
	const valid = { requestId: 1, nodes: seededNodes(2), ticks: 1 };
	const sparse = [...valid.nodes];
	delete sparse[0];
	try {
		for (const data of [
			null,
			{},
			[],
			{ ...valid, requestId: undefined },
			{ ...valid, requestId: NaN },
			{ ...valid, requestId: "" },
			{ ...valid, width: Infinity },
			{ ...valid, height: "120" },
			{ ...valid, ticks: NaN },
			{ ...valid, groupBy: 42 },
			{ ...valid, nodes: {} },
			{ ...valid, nodes: sparse },
			{ ...valid, nodes: [{ x: Infinity, y: 0 }] },
			{ ...valid, nodes: [{ x: 1, y: "1" }] },
			{ ...valid, nodes: [{ x: 1, y: 1, pinned: 1 }] },
			{ ...valid, nodes: [{ x: 1, y: 1, groupValues: [null] }] },
			{ ...valid, groupMeta: [{ id: false }] },
			{ ...valid, groupMeta: [{ id: 2, size: NaN }] },
			{ ...valid, edges: [null] },
			{ ...valid, edges: [{ source: 0, target: 2 }] },
			{ ...valid, edges: [{ source: 0.5, target: 1 }] },
			{ ...valid, edges: [{ source: 1, target: 0, weight: "1" }] }
		]) {
			assert.throws(() => self.onmessage({ data }), /Invalid graph layout request/);
		}
		assert.equal(post.mock.calls.length, 0);
	} finally {
		post.mockRestore();
	}
});

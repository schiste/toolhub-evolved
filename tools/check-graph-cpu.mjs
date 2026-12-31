// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parse, VisitorKeys } from "espree";

const paints = new Set(["draw", "drawEdge", "drawNode", "drawGroups", "findNode", "visibleNodes"]);
const rebuilds = new Set([
	"filter",
	"find",
	"visibleNodes",
	"updateVisibility",
	"buildColors",
	"communityColors",
	"getComputedStyle"
]);

function member(node) {
	return node.computed ? node.property.value : node.property.name;
}

// Include inline callbacks in their enclosing paint or tick. The worker's
// setup before the tick loop may resolve edges, groups and weights once.
export function graphCpuViolations(file, source) {
	const errors = [];
	function report(node, message) {
		errors.push(`${file}:${node.loc.start.line} ${message}`);
	}
	function visit(node, parent, scope, tick) {
		if (!node?.type) return;
		const named = node.type.includes("Function") && (node.id?.name || parent.id?.name || parent.key?.name);
		const owner = named || scope;
		const inTick = tick || (owner === "simulate" && node.type === "ForStatement");
		if (paints.has(owner)) {
			if (node.type === "CallExpression") {
				const call = node.callee;
				const name = call.type === "MemberExpression" ? member(call) : call.name;
				if (rebuilds.has(name)) report(node, `${owner}: move ${name} out of paint and hit testing`);
			}
			if (node.type === "NewExpression" && node.callee.name === "Set") {
				report(node, `${owner}: reuse the visible IDs or neighbors`);
			}
		}
		if (inTick || owner === "step" || owner === "applyGroupAttraction") {
			if (node.type === "CallExpression" && ["spring", "prepareAttraction"].includes(node.callee.name)) {
				report(node, `${owner}: move ${node.callee.name} before the tick loop`);
			}
			if (node.type === "MemberExpression") {
				const field = member(node);
				if (field === "weight" || field === "groupValues" || (field === "log" && node.object.name === "Math")) {
					report(node, `${owner}: prepare ${field} once per layout`);
				}
			}
		}
		for (const key of VisitorKeys[node.type]) {
			const children = node[key];
			if (Array.isArray(children)) {
				for (const child of children) visit(child, node, owner, inTick);
			} else {
				visit(children, node, owner, inTick);
			}
		}
	}
	visit(parse(source, { ecmaVersion: "latest", sourceType: "module", loc: true }));
	return errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const files = ["organisms/force-graph.js", "core/graph-layout.js", "workers/graph-layout-worker.js"];
	for (const name of files) {
		const file = `public_html/lib/${name}`;
		for (const error of graphCpuViolations(file, readFileSync(file, "utf8"))) {
			console.error(error);
			process.exitCode = 1;
		}
	}
}

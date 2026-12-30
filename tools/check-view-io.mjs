// SPDX-License-Identifier: GPL-3.0-or-later
// Only compare waits with known independent inputs. Section discovery and
// seeding, for example, must still precede summary reads.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parse, VisitorKeys } from "espree";

function walk(node, visit, wait) {
	if (!node?.type || node.type.includes("Function")) return;
	const group = node.type === "AwaitExpression" ? node : wait;
	visit(node, group);
	for (const key of VisitorKeys[node.type]) {
		const child = node[key];
		if (Array.isArray(child)) for (const item of child) walk(item, visit, group);
		else walk(child, visit, group);
	}
}

function readsMembersSheet(node) {
	if (node.type !== "MemberExpression" || node.object.name !== "ROUTE_STYLES") return false;
	const { test, consequent, alternate } = node.property;
	return (
		test?.operator === "===" &&
		test.left.name === "specifier" &&
		test.right.value === "./members.js" &&
		consequent.value === "./authors.js" &&
		alternate.name === "specifier"
	);
}

export function viewIoViolations(file, source) {
	const tree = parse(source, { ecmaVersion: "latest", sourceType: "module", loc: true });
	const errors = [];
	function report(node, message) {
		errors.push(`${file}:${node.loc.start.line} ${message}`);
	}
	for (const root of tree.body) {
		const fn = root.declaration ?? root;
		if (fn.type !== "FunctionDeclaration") continue;
		const name = fn.id.name;
		if (name === "loadRouteModule") {
			let alias = false;
			walk(fn.body, (node) => {
				if (readsMembersSheet(node)) alias = true;
			});
			if (!alias) report(fn, "start the authors stylesheet for the members alias at module load");
		}
		if (name === "viewApiDocs") {
			let uiWait;
			walk(fn.body, (node, wait) => {
				if (
					wait &&
					node.type === "ImportExpression" &&
					/\/(?:api-explorer|toolinfo-docs)\.js$/.test(node.source.value)
				) {
					uiWait = wait;
				}
				if (
					uiWait &&
					node.start >= uiWait.end &&
					node.type === "CallExpression" &&
					node.callee.name === "catalogEndpoints"
				) {
					report(node, "start the catalog read alongside the API documentation imports");
				}
			});
		}
		if (["composedHomeModel", "homeSectionsModel", "enrichHomeTools"].includes(name)) {
			const waits = new Map();
			walk(fn.body, (node, wait) => {
				if (wait && node.type === "CallExpression" && node.callee.name === "attachEvolvedSummaries") {
					waits.set(node.arguments[0]?.name, wait);
				}
			});
			const featured = waits.get("featured");
			const recent = waits.get("recentTools");
			if (featured && recent && featured !== recent) {
				report(recent, "share one summary grace period across both home sections");
			}
		}
	}
	return errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	for (const file of ["home", "static", "router"]) {
		const path = `public_html/views/${file}.js`;
		for (const error of viewIoViolations(path, readFileSync(path, "utf8"))) {
			console.error(error);
			process.exitCode = 1;
		}
	}
}

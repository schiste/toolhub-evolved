// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parse, VisitorKeys } from "espree";

const paths = [
	"molecules/change-review",
	"organisms/command-palette",
	"organisms/tool-card",
	"organisms/toolinfo-generator"
];

function nameOf(node) {
	return node?.name ?? node?.property?.name ?? node?.property?.value;
}

// Only the array on the opposite side of the edit is unbounded here.
// String tests on individual values are legitimate.
function checkCall(node, scope, iteration) {
	const method = nameOf(node.callee);
	const target = nameOf(node.callee.object);
	if (
		scope === "fieldChange" &&
		method === "includes" &&
		((iteration === "before" && target === "after") || (iteration === "after" && target === "before"))
	) {
		return "index the opposite list before filtering";
	}
	if (scope === "setActiveIndex" && ["render", "commandItems", "replaceChildren", "renderOption"].includes(method)) {
		return "update the old and new options without rebuilding the list";
	}
	if (scope === "authorLink" || iteration) {
		const source = node.callee.object;
		if (
			method === "personForRelationshipLabel" ||
			method === "relationshipLabelLookup" ||
			(method === "find" && (target === "authorObjs" || nameOf(source?.left) === "authorObjs"))
		) {
			return "index people and fallback handles once per card";
		}
	}
	if (scope === "collect" || scope === "refresh") {
		if (["prefillToolinfo", "initialRecord", "structuredClone"].includes(method)) return "prefill once per form";
		if (target === "form" && ["querySelector", "querySelectorAll"].includes(method)) {
			return "bind fixed controls on mount";
		}
	}
}

export function controlCpuViolations(file, source) {
	const tree = parse(source, { ecmaVersion: "latest", sourceType: "module", loc: true });
	const errors = [];
	function visit(node, owner, iteration) {
		if (!node?.type) return;
		let scope = node.type === "FunctionDeclaration" ? node.id?.name : owner;
		if (
			node.type === "VariableDeclarator" &&
			node.init?.type.includes("Function") &&
			["fieldChange", "setActiveIndex", "authorLink", "collect", "refresh"].includes(node.id.name)
		) {
			scope = node.id.name;
		}
		if (node.type === "CallExpression") {
			const message = checkCall(node, scope, iteration);
			if (message) errors.push(`${file}:${node.loc.start.line} ${message}`);
			if (["map", "filter", "forEach"].includes(nameOf(node.callee))) {
				visit(node.arguments[0], scope, nameOf(node.callee.object) ?? true);
				visit(node.callee, scope, iteration);
				return;
			}
		}
		for (const key of VisitorKeys[node.type]) {
			const child = node[key];
			if (Array.isArray(child)) for (const item of child) visit(item, scope, iteration);
			else visit(child, scope, iteration);
		}
	}
	visit(tree);
	return errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	for (const path of paths) {
		const file = `public_html/lib/${path}.js`;
		for (const error of controlCpuViolations(file, readFileSync(file, "utf8"))) {
			console.error(error);
			process.exitCode = 1;
		}
	}
}

// SPDX-License-Identifier: GPL-3.0-or-later
// Check the known hot paths without banning small array operations elsewhere.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parse, VisitorKeys } from "espree";

const isSort = (name) => name === "sort" || name === "toSorted";
const property = (node) => node?.property?.name ?? node?.property?.value;
const recentKeys = new Set([
	"ts",
	"value",
	"Date",
	"recentTitle",
	"recentTypeLabel",
	"ownerFromRecentRow",
	"recentUpdatedBy",
	"recentActionLabel",
	"recentReviewLabel",
	"recentReviewState"
]);

export function viewCpuViolations(file, source) {
	const tree = parse(source, { ecmaVersion: "latest", sourceType: "module" });
	const errors = new Set();
	const report = (node, message) =>
		errors.add(`${file}:${source.slice(0, node.start).split("\n").length} ${message}`);
	let walks = 0;

	function visit(node, scope, inside = []) {
		if (!node) return;
		const name = node.callee && (node.callee.name ?? property(node.callee));
		const receiver = node.callee?.object;
		if (scope === "workColumns" && ["includes", "indexOf"].includes(name)) {
			report(node, "collect work columns in insertion order with a Set");
		}
		if (scope === "aggregateCoverage" && (isSort(name) || ["reduce", "filter", "map"].includes(name))) {
			report(node, "compute coverage totals and oldest dates in one pass");
		}
		if (
			scope === "graphFacetValues" &&
			(name === "Collator" || (name === "localeCompare" && node.arguments.length > 1))
		) {
			report(node, "reuse the facet label collator");
		}
		if (
			inside.some((call) => isSort(call)) &&
			((scope === "sortRecentRows" && recentKeys.has(name)) ||
				(scope === "viewSearch" && name === "completeness"))
		) {
			report(node, "compute sort keys once per row");
		}
		if (
			scope === "bindListCandidateSearch" &&
			["includes", "indexOf"].includes(name) &&
			property(receiver) === "tools"
		) {
			report(node, "index selected tools before rendering candidates");
		}
		if (
			scope === "renderListEdit" &&
			inside.includes("addEventListener") &&
			(name === "renderTools" ||
				(node.left?.object?.name === "toolsEl" && property(node.left) === "innerHTML") ||
				(receiver?.name === "toolsEl" && name === "replaceChildren"))
		) {
			report(node, "patch only the affected list rows");
		}
		const ownerCallback =
			(scope === "viewRecent" && inside.includes("enrichRecentOwnersProgressively")) ||
			scope === "updateRecentOwnerCells";
		if (
			ownerCallback &&
			(node.right?.name === "merged" ||
				receiver?.name === "merged" ||
				name === "$$" ||
				name === "querySelectorAll")
		) {
			report(node, "index recent rows and owner cells before enrichment");
		}
		if (name === "collectCustomPropertyNames") {
			walks++;
			if (walks > 1 || inside.some((call) => ["map", "forEach", "loop"].includes(call))) {
				report(node, "walk stylesheets once for all token families");
			}
		}
		if (
			(scope === "renderTokenTarget" &&
				["resolveTokenValues", "getComputedStyle", "getPropertyValue"].includes(name)) ||
			(scope === "renderStyleguideTokens" &&
				inside.includes("map") &&
				(property(node.left) === "innerHTML" || name === "renderTokenTarget"))
		) {
			report(node, "read token values before writing any gallery");
		}
		const context = name || (/^(?:For|While|DoWhile)/.test(node.type) && "loop");
		const nested = context ? [...inside, context] : inside;
		for (const key of VisitorKeys[node.type]) {
			const child = node[key];
			if (Array.isArray(child)) {
				for (const item of child) visit(item, scope, nested);
			} else {
				visit(child, scope, key === "callee" ? inside : nested);
			}
		}
	}
	for (const root of tree.body) {
		const fn = root.declaration ?? root;
		if (fn.type === "FunctionDeclaration") visit(fn.body, fn.id.name);
	}
	return [...errors];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	for (const view of ["graph", "lists", "recent", "search", "styleguide", "userscripts", "workers"]) {
		const file = `public_html/views/${view}.js`;
		for (const error of viewCpuViolations(file, readFileSync(file, "utf8"))) {
			console.error(error);
			process.exitCode = 1;
		}
	}
}

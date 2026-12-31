// SPDX-License-Identifier: GPL-3.0-or-later
import { pathToFileURL } from "node:url";
import { parse } from "espree";
import { checkBrowserFiles } from "./browser-sources.mjs";

// Explicit cache owners have eviction, reset and race tests. Literal tuples
// and schema-derived maps describe fixed vocabularies, not runtime caches.
const owners = new Map([
	[
		"lib/core/api.js",
		["apiCache", "apiInflight", "backendGetCache", "backendGetInflight", "apiServerStaleFollowups"]
	],
	["lib/core/signals.js", ["evolvedSummaryCache", "evolvedSummaryMissing", "summaryJobs"]],
	["lib/atoms/avatar.js", ["ICON_META_CACHE"]],
	["views/router.js", ["routeModules", "routeStyleLoads"]],
	["views/home.js", ["personalHomeCache", "personalHomeRequests"]]
]);
const storage = new Set(["lib/core/store.js", "lib/core/device-storage.js"]);

export function cacheLifetimeViolations(file, source) {
	if (!/\b(?:Map|setItem|memoizeAsync|setBoundedCacheEntry)\b/.test(source)) return [];
	const tree = parse(source, { ecmaVersion: "latest", sourceType: "module", loc: true });
	const errors = [];
	if (
		file === "views/router.js" &&
		source.includes("routeStyleLoads.set(") &&
		!source.includes("routeStyleLoads.delete(")
	) {
		errors.push(`${file}: release failed stylesheet promises`);
	}
	function flag(node, reason) {
		errors.push(`${file}:${node.loc.start.line} ${reason}`);
	}
	for (const statement of tree.body) {
		const decl = statement.declaration ?? statement;
		for (const { init, id } of decl.declarations ?? []) {
			if (
				init?.type === "NewExpression" &&
				init.callee.name === "Map" &&
				init.arguments.length === 0 &&
				!owners.get(file)?.includes(id.name)
			) {
				flag(init, "use a bounded cache with a reset policy");
			}
			if (
				init?.callee?.name === "memoizeAsync" &&
				["lib/core/similarity.js", "lib/core/graph.js"].includes(file)
			) {
				flag(init, "expire and reset derived catalog snapshots");
			}
		}
	}
	function visit(node) {
		if (!node?.type) return;
		if (node.type === "CallExpression") {
			const member = node.callee;
			const property = member.property?.name ?? member.property?.value;
			if (
				property === "setItem" &&
				(member.object.name === "localStorage" ||
					(member.object.property?.name ?? member.object.property?.value) === "localStorage") &&
				!storage.has(file)
			) {
				flag(node, "write through a storage adapter");
			}
			if (
				file === "lib/core/api.js" &&
				member.name === "setBoundedCacheEntry" &&
				node.arguments[0]?.name === "backendGetCache" &&
				node.arguments[2]?.properties?.some((p) => p.value?.type === "Literal" && p.value.value === null)
			) {
				flag(node, "do not retain failed reads");
			}
		}
		for (const value of Object.values(node)) {
			if (Array.isArray(value)) value.forEach((child) => visit(child));
			else if (value?.type) visit(value);
		}
	}
	if (source.includes("setItem") || file === "lib/core/api.js") visit(tree);
	return errors;
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) checkBrowserFiles(cacheLifetimeViolations);

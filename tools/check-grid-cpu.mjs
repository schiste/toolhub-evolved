// SPDX-License-Identifier: GPL-3.0-or-later
// Only check collection views and their card helpers. Single cards, the
// eight-item home previews and the twelve-item local strip are intentional.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parse, VisitorKeys } from "espree";

const collections = new Set([
	"viewLists",
	"viewList",
	"viewFavorites",
	"viewMyLists",
	"viewMyTools",
	"viewFeaturedTools",
	"personalToolsSectionHTML",
	"addToolSubGrid",
	"relatedTools",
	"viewSearch"
]);
const checked = new Set([
	...collections,
	"toolCard",
	"toolGrid",
	"toolsGridHTML",
	"pagedGrid",
	"directoryToolResult",
	"directoryToolSection"
]);
const iterations = new Set(["map", "forEach", "grid", "flatMap", "filter"]);
const reads = new Set(["favNames", "getUserContext", "isFav", "cardSnapshot"]);

export function gridCpuViolations(file, source) {
	const errors = [];
	function visit(node, scope, paged, loop) {
		if (!node?.type) return;
		const name = node.callee?.name ?? node.callee?.property?.name;
		const report = (why) => errors.push(`${file}:${node.loc.start.line} ${why}`);
		if (
			(loop && reads.has(name)) ||
			(scope === "toolCard" &&
				(reads.has(name) || name === "favBtn" || (name === "fitChip" && node.arguments.length < 2))) ||
			(name === "toolCard" && node.arguments.length < 3 && (loop || scope === "directoryToolResult"))
		) {
			report("pass one context and favorites snapshot to all cards on the page");
		}
		if (
			collections.has(scope) &&
			!paged &&
			(["toolsTable", "toolsGridHTML", "grid", "toolCard"].includes(name) ||
				(name === "toolGrid" && !(scope === "viewSearch" && node.arguments[0]?.name === "local")))
		) {
			report("page the collection before rendering cards or table rows");
		}
		if (scope === "pagedGrid" && name === "render" && node.arguments[0]?.name === "items") {
			report("slice the collection before rendering");
		}
		for (const key of VisitorKeys[node.type]) {
			const nested = key !== "callee";
			const child = node[key];
			const walk = (item) =>
				visit(
					item,
					scope,
					paged || (nested && name === "pagedGrid"),
					loop || (nested && iterations.has(name)) || node.type.startsWith("For")
				);
			if (Array.isArray(child)) {
				for (const item of child) walk(item);
			} else {
				walk(child);
			}
		}
	}
	// Limit parsing of the large route modules to the named top-level functions.
	// Keep newlines so reported line numbers refer to the original source.
	const lines = source.split("\n");
	let include = false;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const declaration = /^(?:export )?(?:async )?function (\w+)\(/.exec(line);
		if (declaration) include = checked.has(declaration[1]);
		if (!include) lines[i] = "";
		if (line === "}") include = false;
	}
	const tree = parse(lines.join("\n"), { ecmaVersion: "latest", sourceType: "module", loc: true });
	for (const statement of tree.body) {
		const fn = statement.declaration ?? statement;
		if (fn.type === "FunctionDeclaration") visit(fn.body, fn.id.name, false, false);
	}
	return errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const views = ["search", "home", "lists", "authors", "toolforms", "my-tools"];
	const paths = [...views.map((view) => `views/${view}`), "lib/organisms/tool-card", "lib/organisms/grid"];
	for (const path of paths) {
		const file = `public_html/${path}.js`;
		for (const error of gridCpuViolations(file, readFileSync(file, "utf8"))) {
			console.error(error);
			process.exitCode = 1;
		}
	}
}

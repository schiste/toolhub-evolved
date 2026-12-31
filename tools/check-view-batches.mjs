// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parse, VisitorKeys } from "espree";

const views = ["home", "my-tools", "authors", "search", "toolforms", "tool"];
const owners = new Set([
	"readPersonalToolsCache",
	"myTools",
	"resolvedTools",
	"directoryToolSection",
	"directoryToolResult",
	"localStrip",
	"addToolSubGrid",
	"authorInlineList"
]);
const iterations = new Set(["map", "flatMap", "filter", "forEach", "reduce"]);
// Directory cards run per row. Verified and possible lists share the same drafts.
const repeatedHelpers = new Set(["resolvedTools", "directoryToolResult"]);
const singles = new Set(["normalizeTool", "localToolBase", "newToolBase", "toolNewMap"]);

export function viewBatchViolations(file, source) {
	const tree = parse(source, { ecmaVersion: "latest", sourceType: "module", loc: true });
	const errors = new Set();
	const imports = new Map();
	for (const item of tree.body) {
		if (item.type !== "ImportDeclaration") continue;
		for (const spec of item.specifiers) {
			imports.set(spec.local.name, spec.imported?.name ?? "*");
		}
	}
	// A method on a batch is safe. A named or namespace import reads storage.
	function single(node) {
		if (node?.type === "Identifier") return singles.has(imports.get(node.name) ?? node.name);
		return imports.get(node?.object?.name) === "*" && singles.has(node.property.name);
	}
	for (const item of tree.body) {
		const fn = item.declaration ?? item;
		if (fn.type !== "FunctionDeclaration" || !owners.has(fn.id.name)) continue;
		let batches = 0;
		function visit(node, repeated) {
			if (!node?.type) return;
			const callee = node.callee;
			const name = imports.get(callee?.name) ?? callee?.name ?? callee?.property?.name;
			const iterator = iterations.has(name);
			const report = (message) => errors.add(`${file}:${node.loc.start.line} ${message}`);
			if (repeated && (name === "personForRelationshipLabel" || name === "relationshipLabelLookup")) {
				report("index author labels once per tool");
			}
			if (name === "toolBatch") batches++;
			if (
				(repeated && single(callee)) ||
				(name === "toolBatch" && (repeated || batches > 1)) ||
				(iterator && single(node.arguments[0])) ||
				(repeatedHelpers.has(name) && node.arguments.some((arg) => single(arg)))
			) {
				report("share one toolBatch across the synchronous view rows");
			}
			for (const key of VisitorKeys[node.type]) {
				const child = node[key];
				const loop = key === "body" && /^(?:For|While|DoWhile)/.test(node.type);
				if (Array.isArray(child)) {
					for (const part of child) {
						const callback = iterator && key === "arguments" && part.type.includes("Function");
						visit(part, repeated || callback);
					}
				} else {
					visit(child, repeated || loop);
				}
			}
		}
		visit(fn.body, repeatedHelpers.has(fn.id.name));
	}
	return [...errors];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	for (const view of views) {
		const file = `public_html/views/${view}.js`;
		for (const error of viewBatchViolations(file, readFileSync(file, "utf8"))) {
			console.error(error);
			process.exitCode = 1;
		}
	}
}

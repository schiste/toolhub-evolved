// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { pathToFileURL } from "node:url";
import { parse } from "espree";

const layers = ["lib/core/", "lib/atoms/", "lib/molecules/", "lib/organisms/", "views/"];
const transport = new Set([
	"apiGetResponse",
	"apiGet",
	"fetchRead",
	"apiCached",
	"paginate",
	"backendGetJson",
	"backendWriteJson",
	"serverWrite",
	"officialWrite",
	"clearApiCache"
]);
const rank = (file) => layers.findIndex((prefix) => file.startsWith(prefix));

function imports(source) {
	const tree = parse(source, { ecmaVersion: "latest", sourceType: "module", comment: true, loc: true });
	const result = [];
	// Static module declarations occur only at the top level. Descend for lazy imports.
	const lazy = /\bimport\s*[(/]/.test(source);
	function walk(node) {
		if (!node || typeof node !== "object") return;
		if (
			["ImportDeclaration", "ExportAllDeclaration", "ExportNamedDeclaration", "ImportExpression"].includes(
				node.type
			) &&
			typeof node.source?.value === "string"
		) {
			const names = (node.specifiers || []).map((spec) =>
				spec.type === "ImportNamespaceSpecifier" ? "*" : spec.imported?.name || spec.local?.name || "*"
			);
			result.push([node.source.value, node.loc.start.line, node.type === "ImportExpression" ? ["*"] : names]);
		}
		if (!lazy) return;
		for (const child of Object.values(node)) {
			if (Array.isArray(child)) child.forEach((value) => walk(value));
			else if (child?.type) walk(child);
		}
	}
	for (const node of tree.body) walk(node);
	for (const comment of tree.comments) {
		if (!comment.value.startsWith("*")) continue;
		for (const match of comment.value.matchAll(/(?:\bimport\(\s*|@import[^\n]*?\bfrom\s+)["']([^"']+)["']/g)) {
			const line = comment.loc.start.line + comment.value.slice(0, match.index).split("\n").length - 1;
			result.push([match[1], line, []]);
		}
	}
	return result;
}

export function checkLayers(files) {
	const graph = new Map();
	const errors = [];
	for (const [file, source] of files) {
		const from = rank(file);
		const edges = [];
		graph.set(file, edges);
		for (const [specifier, line, names] of imports(source)) {
			if (!specifier.startsWith(".")) continue;
			const target = normalize(join(dirname(file), specifier));
			const to = rank(target);
			const where = `${file}:${line}`;
			edges.push([target, where]);
			if (from >= 0 && to > from) errors.push(`${where} imports higher layer ${target}`);
			if ((from === 1 || from === 2) && /^lib\/core\/(store|session|serversync|api|routing)\.js$/.test(target)) {
				errors.push(`${where} reads application state or transport ${target}`);
			}
			if (from >= 3 && /^lib\/core\/(api|serversync)\.js$/.test(target)) {
				for (const name of names) {
					if (transport.has(name) || name === "*") errors.push(`${where} imports transport ${name}`);
				}
			}
		}
	}
	const done = new Set(),
		active = [];
	function visit(file) {
		if (done.has(file)) return;
		active.push(file);
		for (const [target, where] of graph.get(file) || []) {
			if (active.includes(target)) {
				errors.push(`${where} cycle ${[...active.slice(active.indexOf(target)), target].join(" -> ")}`);
			} else {
				visit(target);
			}
		}
		active.pop();
		done.add(file);
	}
	for (const file of graph.keys()) visit(file);
	return errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const root = "public_html";
	const files = readdirSync(root, { recursive: true })
		.filter((file) => file.endsWith(".js"))
		.sort();
	const errors = checkLayers(files.map((file) => [file, readFileSync(join(root, file), "utf8")]));
	if (errors.length > 0) {
		console.error(errors.join("\n"));
		process.exitCode = 1;
	}
}

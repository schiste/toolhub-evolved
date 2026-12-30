// SPDX-License-Identifier: GPL-3.0-or-later
import { pathToFileURL } from "node:url";
import { parse, VisitorKeys } from "espree";
import { checkBrowserFiles } from "./browser-sources.mjs";

function nameOf(node) {
	return node?.name ?? node?.property?.name ?? node?.property?.value;
}

function walk(node, visit) {
	if (!node?.type) return;
	visit(node);
	for (const key of VisitorKeys[node.type]) {
		const child = node[key];
		if (Array.isArray(child)) for (const item of child) walk(item, visit);
		else walk(child, visit);
	}
}

export function browserIoViolations(file, source) {
	const home = file === "lib/core/home-data.js";
	// String examples and comments are common. Limit parsing to modules
	// that might call fetch, map a tool reader, or own the home fallback.
	if (!home && !/\bgetTool\b|\bfetch\b\s*[(?/]|\bfetch["']\s*\]\s*[(?/]/.test(source)) return [];
	const tree = parse(source, { ecmaVersion: "latest", sourceType: "module" });
	const errors = [];
	function flag(node, message) {
		const line = source.slice(0, node.start).split("\n").length;
		errors.push(`${file}:${line} ${message}`);
	}
	const bindings = new Map();
	const readers = new Set(["getTool"]);
	const calls = [];
	walk(tree, (node) => {
		if (node.type === "ImportSpecifier" && node.imported.name === "getTool") readers.add(node.local.name);
		if (node.type === "FunctionDeclaration" && node.id) bindings.set(node.id.name, node);
		if (node.type === "VariableDeclarator" && node.id.name) bindings.set(node.id.name, node.init);
		if (node.type === "CallExpression") calls.push(node);
	});
	const resolve = (node) => bindings.get(node?.name) ?? node;
	const fallbacks = new Set();
	for (const call of calls) {
		const method = nameOf(call.callee);
		if (method === "fetch" && file !== "lib/core/api.js") flag(call, "route fetch through lib/core/api.js");
		if (home && method === "catch") {
			walk(resolve(call.arguments[0]), (node) => fallbacks.add(node));
		}
		const [first, second] = call.arguments;
		let callback;
		if (["map", "flatMap", "forEach"].includes(method)) callback = first;
		if (method === "from" && call.callee.object?.name === "Array") {
			const fixed = first?.properties?.some((p) => p.key?.name === "length" && typeof p.value.value === "number");
			if (!fixed) callback = second;
		}
		if (!callback) continue;
		// Check the callback body too, e.g. name => getTool(name).catch(onFailure).
		let reads = readers.has(nameOf(callback));
		walk(resolve(callback), (node) => {
			// A reader may itself be wrapped, e.g. retry(getTool, name).
			if (readers.has(nameOf(node))) reads = true;
		});
		if (reads) flag(call, "use a bounded pool for tool reads");
	}
	if (home) {
		for (const call of calls) {
			if (nameOf(call.callee) === "cachedCanonicalTools" && !fallbacks.has(call)) {
				flag(call, "start the home fallback on the first section failure");
			}
		}
	}
	return errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	checkBrowserFiles(browserIoViolations);
}

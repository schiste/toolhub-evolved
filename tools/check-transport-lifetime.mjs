// SPDX-License-Identifier: GPL-3.0-or-later
import { pathToFileURL } from "node:url";
import { parse, VisitorKeys } from "espree";
import { readFileSync, readdirSync } from "node:fs";

function deadlineSignal(options) {
	const signal = options?.properties?.find((prop) => prop.key?.name === "signal");
	return signal?.value?.object?.name === "controller" && signal?.value?.property?.name === "signal";
}

// Keep the raw Response escape hatch for external consumers. Inside core, the
// transport owns every body read until it settles, including shell requests.
export function transportViolations(file, source) {
	if (!file.startsWith("lib/core/")) return [];
	if (file !== "lib/core/api.js" && !/\bfetch\b\s*[(?/"']|[.[]\s*["']?(?:json|text|getReader)\b/.test(source)) {
		return [];
	}
	const tree = parse(source, { ecmaVersion: "latest", sourceType: "module", loc: true });
	const errors = [];
	function visit(node, parent, outer, finalizing = false) {
		const flag = (message) => errors.push(`${file}:${node.loc.start.line} ${message}`);
		const fn = node.type === "FunctionDeclaration";
		const scope = fn ? { name: node.id.name, releases: new Set() } : outer;
		const owner = file === "lib/core/api.js" ? scope?.name : undefined;
		if (owner === "requestWithDeadline" && node.type === "TryStatement" && node.finalizer) {
			scope.awaited = node.block.body.some(
				(statement) => statement.type === "ReturnStatement" && statement.argument?.type === "AwaitExpression"
			);
		}
		if (node.type === "CallExpression") {
			const call = node.callee;
			const method = call.property?.name ?? call.property?.value;
			if (
				(call.name === "fetch" || method === "fetch") &&
				(owner !== "requestWithDeadline" || !deadlineSignal(node.arguments[1]))
			) {
				flag("fetch inside requestWithDeadline with its controller signal");
			}
			if (
				(method === "json" || method === "text" || method === "getReader") &&
				call.object.name !== "Response" &&
				owner !== "readResponseBody"
			) {
				flag("consume response bodies inside readResponseBody");
			}
			if (owner === "requestWithDeadline") {
				if (call.name === "setTimeout") scope.deadline = true;
				if (call.object?.name === "controller" && method === "abort") scope.aborts = true;
				if (finalizing) scope.releases.add(method ?? call.name);
			}
			if (
				owner === "persistApiCache" &&
				["requestIdleCallback", "setTimeout"].includes(call.name) &&
				parent.type === "ExpressionStatement"
			) {
				flag("retain the scheduled cache write handle");
			}
			if (owner === "flushApiCache" || owner === "clearApiCache") scope.releases.add(call.name);
		}
		for (const key of VisitorKeys[node.type]) {
			const child = node[key];
			if (Array.isArray(child)) {
				for (const item of child) if (item) visit(item, node, scope, finalizing);
			} else if (child) {
				visit(child, node, scope, finalizing || key === "finalizer");
			}
		}
		if (
			fn &&
			owner === "requestWithDeadline" &&
			(!scope.deadline ||
				!scope.aborts ||
				!scope.awaited ||
				!scope.releases.has("clearTimeout") ||
				!scope.releases.has("removeEventListener"))
		) {
			flag("await consumption under an abort deadline, releasing the timer and caller listener in finally");
		}
		if (
			fn &&
			(owner === "flushApiCache" || owner === "clearApiCache") &&
			!scope.releases.has("cancelApiPersistence")
		) {
			flag("retire scheduled cache persistence");
		}
	}
	visit(tree);
	return errors;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	for (const name of readdirSync("public_html/lib/core", { recursive: true }).sort()) {
		if (!name.endsWith(".js")) continue;
		const file = `lib/core/${name}`;
		for (const error of transportViolations(file, readFileSync(`public_html/${file}`, "utf8"))) {
			console.error(error);
			process.exitCode = 1;
		}
	}
}

// SPDX-License-Identifier: GPL-3.0-or-later
import { checkBrowserFiles } from "./browser-sources.mjs";
import { pathToFileURL } from "node:url";
import { parse, VisitorKeys } from "espree";

const mutations =
	/(?:^|-)(?:save|submit|register|verify|create|retry|remove|delete|revert|curation|challenge|action|start|sign|revoke|manage|review|subscribe|thanks|media|export|load-older)(?:-|$)/;

// Avoid parsing whole editors for known read-only handlers. Leave comments
// and computed arguments to the parser.
function hasAction(source) {
	for (const part of source.split("actionHandler").slice(1)) {
		const call = part.trimStart();
		if (call.startsWith("/")) return true;
		if (!call.startsWith("(")) continue;
		const label = /^\(\s*["']([a-z-]+)["']/.exec(call);
		if (!label || mutations.test(label[1])) return true;
	}
	return false;
}

function hasSubmit(source) {
	for (const part of source.split("addEventListener").slice(1)) {
		const call = part.trimStart();
		if (call.startsWith("/") || /^\(\s*\//.test(call)) return true;
		const listener = /^\(\s*["']submit["']\s*,\s*/.exec(call);
		if (!listener) continue;
		const callback = call.slice(listener[0].length);
		if (callback.startsWith("async") || callback.startsWith("/") || callback.startsWith("(")) return true;
	}
	return false;
}

export function concurrencyViolations(file, source) {
	if (
		!source.includes("useEffect") &&
		!hasAction(source) &&
		!(file.endsWith("api.js") && source.includes("Inflight")) &&
		!hasSubmit(source)
	) {
		return [];
	}
	const tree = parse(source, { ecmaVersion: "latest", sourceType: "module", loc: true });
	const errors = [];
	const guarded = new Set();
	function visit(node, parent) {
		if (!node?.type) return;
		const flag = (msg) => errors.push(`${file}:${node.loc.start.line} ${msg}`);
		if (node.type === "CallExpression") {
			const [first, second] = node.arguments;
			const name = node.callee.name ?? node.callee.property?.name;
			if (name === "actionHandler" && mutations.test(first?.value)) {
				flag(`reserve the resource before ${first.value}`);
			}
			if (name === "addEventListener" && first?.value === "submit" && second?.async) {
				flag("guard async submission");
			}
			if (name === "useEffect" && first?.async) flag("use synchronous effect cleanup and cancel stale work");
			if (
				name === "delete" &&
				node.callee.object?.name?.endsWith("Inflight") &&
				parent?.type === "ExpressionStatement" &&
				file.endsWith("api.js") &&
				!guarded.has(node)
			) {
				flag("release the request only if it still owns the key");
			}
		}
		if (node.type === "IfStatement") {
			const test = source.slice(node.test.start, node.test.end);
			if ((test.includes(".get(") && test.includes("===")) || test.includes("predicate(")) {
				const stmt = node.consequent.type === "BlockStatement" ? node.consequent.body : [node.consequent];
				for (const child of stmt) if (child.expression) guarded.add(child.expression);
			}
		}
		for (const key of VisitorKeys[node.type]) {
			const child = node[key];
			if (Array.isArray(child)) for (const item of child) visit(item, node);
			else if (child?.type) visit(child, node);
		}
	}

	visit(tree);
	return errors;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	checkBrowserFiles(concurrencyViolations);
}

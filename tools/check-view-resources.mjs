// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync, readdirSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parse, VisitorKeys } from "espree";

const releases = new Map([
	["setTimeout", "clearTimeout"],
	["setInterval", "clearInterval"],
	["requestAnimationFrame", "cancelAnimationFrame"],
	["requestIdleCallback", "cancelIdleCallback"]
]);

function option(options, key) {
	return options?.properties?.find((p) => (p.key?.name ?? p.key?.value) === key)?.value;
}

// Compare target, event, callback identity and capture. Two anonymous functions
// with identical text are still different callbacks.
function listenerKey(call) {
	const [event, handler, options] = call.arguments;
	const captureOption = option(options, "capture") ?? options;
	const capture = captureOption?.value ?? captureOption?.name ?? false;
	return [call.callee.object.name, event.value ?? event.name, handler.name ?? handler.start, capture].join(":");
}

const candidate =
	/\b(?:document|window)\s*(?:\??\.\s*|\[\s*["'])addEventListener|\b(?:setTimeout|setInterval|requestAnimationFrame|requestIdleCallback)\b|\bretry=|\bimport\s*\([^)]*Date\s*\.\s*now/;

// A named module-level callback registered once behind an initialization guard
// has no per-mount state. An early return by itself is not a guard.
function singleton(body, handler, tree) {
	if (
		!handler.name ||
		!tree.body.some((node) => node.type === "FunctionDeclaration" && node.id?.name === handler.name)
	) {
		return false;
	}
	const guard = body.body?.find(
		(statement) => statement.type === "IfStatement" && statement.consequent.type === "ReturnStatement"
	);
	const flag = guard?.test.name ?? guard?.test.left?.name;
	return (
		flag && body.body.some(({ expression }) => expression?.left?.name === flag && expression.right?.value === true)
	);
}

export function viewResourceViolations(file, source) {
	if (!candidate.test(source)) return [];
	const tree = parse(source, { ecmaVersion: "latest", sourceType: "module" });
	const checks = [];
	const removed = new Set();
	const released = new Set();
	const cacheReads = new Set();
	const cacheWrites = new Set();
	function requireCleanup(node, ok, message) {
		checks.push(() => (ok() ? [] : [`${file}:${source.slice(0, node.start).split("\n").length} ${message}`]));
	}

	function inspectCall(node, parent, scope) {
		const name = node.callee.property?.name ?? node.callee.property?.value ?? node.callee.name;
		const target = node.callee.object?.name;
		const [first, handler, options] = node.arguments;
		if (target === "document" || target === "window") {
			if (name === "removeEventListener") removed.add(listenerKey(node));
			if (name === "addEventListener" && scope) {
				const teardown = first.value === "toolhub:route-render-start";
				const once = teardown && option(options, "once")?.value === true;
				const signal = option(options, "signal");
				if (once || (signal && signal.type !== "Literal" && signal.name !== "undefined")) return;
				if (teardown && singleton(scope.body, handler, tree)) return;
				requireCleanup(node, () => removed.has(listenerKey(node)), "release the global listener on route exit");
			}
		}
		if (scope && releases.has(name)) {
			const id = (parent.id ?? parent.left)?.name;
			requireCleanup(
				node,
				() => id && released.has(`${scope.start}:${releases.get(name)}:${id}`),
				`pair ${name} with ${releases.get(name)}`
			);
		}
		if (first?.name) released.add(`${scope?.start}:${name}:${first.name}`);
		if (name === "get") cacheReads.add(`${scope?.start}:${target}:${first?.name}`);
		if (name === "set") cacheWrites.add(`${scope?.start}:${target}:${first?.name}`);
	}

	function visit(node, parent, owner) {
		if (!node?.type) return;
		const scope = owner ?? (node.type.includes("Function") ? node : null);
		if (node.type === "CallExpression") inspectCall(node, parent, scope);
		if (node.type === "ImportExpression" && /retry=|Date\s*\.\s*now/.test(source.slice(node.start, node.end))) {
			const specifier = node.source.expressions?.[0]?.name;
			requireCleanup(
				node,
				() =>
					specifier &&
					[...cacheReads].some(
						(key) =>
							key.startsWith(`${scope?.start}:`) && key.endsWith(`:${specifier}`) && cacheWrites.has(key)
					),
				"reuse a retry by canonical module specifier"
			);
		}
		for (const key of VisitorKeys[node.type]) {
			const child = node[key];
			if (Array.isArray(child)) for (const item of child) visit(item, node, scope);
			else if (child?.type) visit(child, node, scope);
		}
	}
	// Avoid walking unrelated page markup, parsers and formatters.
	for (const root of tree.body) {
		if (
			candidate.test(source.slice(root.start, root.end)) ||
			source.slice(root.start, root.end).includes("removeEventListener")
		) {
			visit(root);
		}
	}
	return checks.flatMap((check) => check());
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const root = "public_html/views";
	for (const file of readdirSync(root, { recursive: true }).sort()) {
		if (!file.endsWith(".js")) continue;
		for (const error of viewResourceViolations(file, readFileSync(`${root}/${file}`, "utf8"))) {
			console.error(error);
			process.exitCode = 1;
		}
	}
}

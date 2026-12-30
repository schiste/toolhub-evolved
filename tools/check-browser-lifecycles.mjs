// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync, readdirSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parse } from "espree";

const flag =
	/^(?:is|has|was)?(?:loading|submitting|pending|error|failed|success|processed|processing|done|completed|cancelled)$/i;
const candidate = /\b(\w+)\??\s*[:=]\s*(?:true|false|!|Boolean|boolean)/g;

export function lifecycleViolations(file, source) {
	const words = new Set([...source.matchAll(candidate)].map(([, name]) => name).filter((name) => flag.test(name)));
	if (words.size < 3 && !(words.has("loading") && words.has("error") && source.includes("@typedef"))) return [];

	const tree = parse(source, { ecmaVersion: "latest", sourceType: "module", comment: true, loc: true });
	const errors = [];
	function report(node, names) {
		errors.push(
			`${file}:${node.loc.start.line} model conflicting lifecycle flags as states: ${[...names].sort().join(", ")}`
		);
	}
	for (const comment of tree.comments) {
		if (!comment.value.includes("@typedef")) continue;
		const names = new Set(
			[...comment.value.matchAll(/\b(\w+)\??\s*:\s*boolean\b/g)]
				.map(([, name]) => name)
				.filter((name) => flag.test(name))
		);
		if (names.size >= 3 || (names.has("loading") && names.has("error"))) report(comment, names);
	}
	function visit(node, scope) {
		if (!node?.type) return;
		const nested =
			/^(?:Program|ObjectExpression|ClassBody|ArrowFunctionExpression|FunctionDeclaration|FunctionExpression)$/.test(
				node.type
			);
		const names = nested ? new Set() : scope;
		const key = node.id ?? node.key ?? node.left;
		const value = node.init ?? node.value ?? node.right;
		if (
			flag.test(key?.name) &&
			(typeof value?.value === "boolean" || value?.operator === "!" || value?.callee?.name === "Boolean")
		) {
			names.add(key.name);
		}
		for (const child of Object.values(node)) {
			if (Array.isArray(child)) {
				for (const item of child) visit(item, names);
			} else if (child?.type) {
				visit(child, names);
			}
		}
		if (nested && names.size >= 3) report(node, names);
	}
	visit(tree, new Set());
	return errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const root = "public_html";
	for (const file of readdirSync(root, { recursive: true }).sort()) {
		if (!file.endsWith(".js")) continue;
		for (const error of lifecycleViolations(file, readFileSync(`${root}/${file}`, "utf8"))) {
			console.error(error);
			process.exitCode = 1;
		}
	}
}

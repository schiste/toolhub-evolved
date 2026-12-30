// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync, readdirSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parse } from "espree";

function silent(body, promise = false) {
	if (!body) return false;
	if (body.type === "BlockStatement") {
		const statements = body.body.filter((s) => s.type !== "EmptyStatement");
		return (
			statements.length === 0 ||
			(statements.length === 1 &&
				statements[0].type === "ReturnStatement" &&
				(!statements[0].argument || silent(statements[0].argument, promise)))
		);
	}
	return (
		(promise &&
			(body.type === "Literal" ||
				(body.type === "ArrayExpression" && body.elements.length === 0) ||
				(body.type === "ObjectExpression" &&
					body.properties.every((p) => p.type === "Property" && silent(p.value, true))))) ||
		body.name === "undefined" ||
		body.value === null ||
		(body.type === "UnaryExpression" && body.operator === "void" && body.argument.type === "Literal")
	);
}

// Skip obvious handlers, leaving comments and unusual bindings to the parser.
function candidate(source) {
	if (source.includes("allSettled")) return true;
	return source
		.split(/\bcatch\b/)
		.slice(1)
		.some((part) => {
			const brace = part.indexOf("{");
			const prefix = brace < 0 ? part : part.slice(0, brace);
			// Comments and destructured parameters can change the first brace's meaning.
			if (prefix.includes("=>") || prefix.includes("/") || /\(\s*$/.test(prefix)) return true;

			return brace >= 0 && /^[;\s]*(?:\}|return\b|\/)/.test(part.slice(brace + 1));
		});
}
export function failureViolations(file, source) {
	if (!candidate(source)) return [];
	const tree = parse(source, { ecmaVersion: "latest", sourceType: "module" });
	const errors = [];
	function visit(node, parent, grandparent) {
		if (!node?.type) return;
		const method = node.callee?.property?.name ?? node.callee?.property?.value;
		if (
			(node.type === "CatchClause" && silent(node.body)) ||
			(method === "catch" && silent(node.arguments[0]?.body, true))
		) {
			errors.push(`${file}:${source.slice(0, node.start).split("\n").length} silent catch`);
		}
		if (
			method === "allSettled" &&
			(parent.type === "ExpressionStatement" ||
				parent.type === "UnaryExpression" ||
				(parent.type === "AwaitExpression" && grandparent.type === "ExpressionStatement") ||
				(parent.property?.name === "then" && grandparent.arguments?.[0]?.params?.length === 0))
		) {
			errors.push(`${file}:${source.slice(0, node.start).split("\n").length} inspect settled results`);
		}
		for (const child of Object.values(node)) {
			if (Array.isArray(child)) for (const item of child) visit(item, node, parent);
			else if (child?.type) visit(child, node, parent);
		}
	}
	visit(tree);
	return errors;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const root = "public_html";
	for (const file of readdirSync(root, { recursive: true }).sort()) {
		if (!file.endsWith(".js")) continue;
		for (const error of failureViolations(file, readFileSync(`${root}/${file}`, "utf8"))) {
			console.error(error);
			process.exitCode = 1;
		}
	}
}

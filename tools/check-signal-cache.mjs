// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parse, VisitorKeys } from "espree";

const file = "public_html/lib/core/signals.js";

// Keep the checks local to the membership and summary owners. Preferences and
// unrelated callers of memoizeAsync have different lifetime requirements.
export function signalCacheViolations(source) {
	const tree = parse(source, { ecmaVersion: "latest", sourceType: "module", loc: true });
	const errors = [];
	const imports = new Map();
	for (const item of tree.body) {
		if (item.type !== "ImportDeclaration") continue;
		for (const spec of item.specifiers) imports.set(spec.local.name, spec.imported?.name);
	}
	const nameOf = (node) => imports.get(node?.name) ?? node?.name ?? node?.property?.name;
	function visit(node, owner, parsing = false) {
		if (!node?.type) return;
		const scope = node.type === "FunctionDeclaration" ? node.id.name : owner;
		const flag = (message) => errors.push(`${file}:${node.loc.start.line} ${message}`);
		const call = nameOf(node.callee);
		if (
			node.type === "VariableDeclarator" &&
			node.id.name === "listMemberships" &&
			nameOf(node.init?.callee) === "memoizeAsync"
		) {
			flag("membership results must expire and allow a newer seed");
		}
		if (parsing && call === "getItem" && node.arguments[0]?.name === "LIST_MEMBERSHIPS_CACHE_KEY") {
			flag("bound membership storage before parsing");
		}
		if (scope !== "drainSummaryJobs" && call === "refreshEvolvedSummaryBatch") {
			flag("send direct and idle summary work through the shared concurrency limit");
		}
		if (
			node.type === "ExpressionStatement" &&
			["scheduleIdle", "persistEvolvedSummaries", "refreshEvolvedSummaries"].includes(scope) &&
			["scheduleIdle", "setTimeout", "requestIdleCallback"].includes(nameOf(node.expression.callee))
		) {
			flag("retain the summary timer handle for cancellation on reset");
		}
		if (
			scope === "attachEvolvedSummaries" &&
			call === "push" &&
			node.callee.object?.name === "stale" &&
			node.arguments[0]?.property?.name === "name"
		) {
			flag("derive refreshes from the bounded set of visible names");
		}
		if (
			scope === "storeEvolvedSummary" &&
			node.type === "ObjectExpression" &&
			node.properties.some(
				(prop) =>
					prop.key?.name === "summary" &&
					prop.value?.type === "ConditionalExpression" &&
					prop.value.consequent.property?.name === "summary"
			) &&
			node.properties.some((prop) => prop.key?.name === "ts" && prop.value.type === "Identifier")
		) {
			flag("a preserved full summary must retain its own timestamp");
		}
		for (const key of VisitorKeys[node.type]) {
			const child = node[key];
			const next = parsing || (scope === "readMembershipCache" && call === "parseJson");
			if (Array.isArray(child)) for (const part of child) visit(part, scope, next);
			else visit(child, scope, next);
		}
	}
	visit(tree);
	return errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	for (const error of signalCacheViolations(readFileSync(file, "utf8"))) {
		console.error(error);
		process.exitCode = 1;
	}
}

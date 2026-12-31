// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync, readdirSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parse, VisitorKeys } from "espree";

const owners = /^lib\/core\/(?:api|author-index|home-data|people|signals|similarity|tool-normalizer|tool-search)\.js$/;
const iterations = new Set(["map", "flatMap", "forEach", "filter", "reduce"]);
const singles = new Set(["normalizeTool", "normalizeList", "localToolBase", "newToolBase", "readTool"]);

function nameOf(node) {
	return node?.name ?? node?.property?.name ?? node?.property?.value;
}

// Only the catalog owners have these costs. In particular, keep single-record
// normalization, the similarity score sort and comparisons of actual changes.
export function coreCpuViolations(file, source) {
	if (!owners.test(file)) return [];
	const tree = parse(source, { ecmaVersion: "latest", sourceType: "module", loc: true });
	const errors = new Set();
	const aliases = new Map(
		tree.body
			.flatMap((node) => (node.type === "ImportDeclaration" ? node.specifiers : []))
			.filter((specifier) => specifier.imported)
			.map(({ local, imported }) => [local.name, imported.name])
	);
	const resolve = (node) => aliases.get(node?.name) ?? nameOf(node);
	function visit(node, owner, repeated, limited) {
		if (!node?.type) return;
		const scope = node.type === "FunctionDeclaration" ? node.id?.name : owner;
		const call = node.type === "CallExpression" ? resolve(node.callee) : undefined;
		const iteration = iterations.has(call);
		const flag = (message) => errors.add(`${file}:${node.loc.start.line} ${message}`);
		if (scope === "rankFitsFirst") {
			if (call === "sort" || call === "toSorted") flag("partition fits in one stable pass");
			if ((call === "fitsContext" && node.arguments.length < 2) || (repeated && call === "getUserContext")) {
				flag("read context once before ranking");
			}
		}
		if (scope === "nearestNeighbors" && repeated && !limited && call === "sharedTermsForVector") {
			flag("compute shared terms only for the selected neighbors");
		}
		if (
			scope === "attachEndorsements" &&
			node.type === "VariableDeclarator" &&
			resolve(node.init?.callee) === "readMembershipCache"
		) {
			flag("prefer resolved memberships before reading browser storage");
		}
		const mapper = iteration
			? node.arguments[0]
			: node.type === "Property" && node.key.name === "map"
				? node.value
				: null;
		if (
			(mapper?.type === "Identifier" && singles.has(resolve(mapper))) ||
			(repeated && node.callee?.type === "Identifier" && (singles.has(call) || call === "toolBatch"))
		) {
			flag("share one toolBatch per synchronous group or page");
		}
		const loop = /^For(?:In|Of)?Statement$/.test(node.type);
		for (const key of VisitorKeys[node.type]) {
			const child = node[key];
			const callback = iteration && key === "arguments";
			const many = repeated || (loop && key === "body") || callback;
			const sliced = limited || (callback && resolve(node.callee.object?.callee) === "slice");
			if (Array.isArray(child)) for (const item of child) visit(item, scope, many, sliced);
			else visit(child, scope, many, sliced);
		}
	}
	visit(tree);
	return [...errors];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	for (const name of readdirSync("public_html/lib/core").sort()) {
		const file = `lib/core/${name}`;
		if (!owners.test(file)) continue;
		for (const error of coreCpuViolations(file, readFileSync(`public_html/${file}`, "utf8"))) {
			console.error(error);
			process.exitCode = 1;
		}
	}
}

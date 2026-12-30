// SPDX-License-Identifier: GPL-3.0-or-later
import { checkBrowserFiles } from "./browser-sources.mjs";
import { pathToFileURL } from "node:url";
import { parse, VisitorKeys } from "espree";

export function policyViolations(file, source) {
	// Only parse files with candidate expressions. Comment markers still
	// go through Espree so inline comments cannot bypass a policy.
	const formatting = /Intl\s*(?:\.|\[|\/)|toLocale(?:Date|Time)?String/;
	const pagination = /function\s*(?:\/|positiveInteger)|PAGE_SIZE_OPTIONS\s*(?:\/|\.\s*(?:\/|includes))/;
	const fields = /(?:FIELD_LABELS|CATALOG_PROVENANCE_LABELS)\s*(?:\[|\/)/;
	const writes = /deleteOfficialTool\s*(?:\(|\/)|demoListGet/;
	const validation = /wiktionary|\.\s*protocol/;
	if (![formatting, pagination, fields, writes, validation].some((rule) => rule.test(source))) return [];
	const tree = parse(source, { ecmaVersion: "latest", sourceType: "module" });
	const errors = [];
	const report = (node, policy) =>
		errors.push(`${file}:${source.slice(0, node.start).split("\n").length} use ${policy}`);
	const calls = new Map();
	function visit(node) {
		if (!node) return;
		if (file !== "lib/core/formatters.js" && node.type === "MemberExpression") {
			const key = node.computed ? node.property.value : node.property.name;
			if (
				(node.object.name === "Intl" && !["getCanonicalLocales", "PluralRules"].includes(key)) ||
				["toLocaleString", "toLocaleDateString", "toLocaleTimeString"].includes(key)
			) {
				report(node, "lib/core/formatters.js");
			}
		}
		if (node.type === "CallExpression") {
			calls.set(node.callee.name, node);
			if (
				node.callee.object?.name === "PAGE_SIZE_OPTIONS" &&
				node.callee.property?.name === "includes" &&
				file !== "lib/core/paging.js"
			) {
				report(node, "resolvePageSize");
			}
		}
		if (
			node.type === "FunctionDeclaration" &&
			node.id?.name === "positiveInteger" &&
			file !== "lib/core/paging.js"
		) {
			report(node, "paging.js");
		}
		if (
			node.regex?.pattern.includes("wiktionary") &&
			node.regex.pattern.includes("mediawiki") &&
			file !== "lib/core/tool-validation.js"
		) {
			report(node, "tool-validation.js");
		}
		if (
			node.type === "BinaryExpression" &&
			node.left.property?.name === "protocol" &&
			node.right.value === "http:" &&
			file !== "lib/core/dom.js"
		) {
			report(node, "isHttpUrl");
		}
		if (
			node.type === "MemberExpression" &&
			node.computed &&
			["FIELD_LABELS", "CATALOG_PROVENANCE_LABELS"].includes(node.object.name)
		) {
			report(node, "catalogFieldLabel");
		}
		if (
			node.type === "IfStatement" &&
			node.consequent.type === "ReturnStatement" &&
			source.slice(node.test.start, node.test.end).includes("demoListGet")
		) {
			report(node, "finishListPublication before checking draft versions");
		}
		for (const key of VisitorKeys[node.type]) {
			const child = node[key];
			if (Array.isArray(child)) child.forEach((item) => visit(item));
			else visit(child);
		}
	}
	visit(tree);
	if (calls.has("deleteOfficialTool") && !calls.has("mayDeleteOfficialTool")) {
		report(calls.get("deleteOfficialTool"), "mayDeleteOfficialTool");
	}
	return errors;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) checkBrowserFiles(policyViolations);

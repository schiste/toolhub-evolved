// SPDX-License-Identifier: GPL-3.0-or-later
import { checkBrowserFiles } from "./browser-sources.mjs";
import { pathToFileURL } from "node:url";
import { parse, VisitorKeys } from "espree";

const owners = new Set(["views/home.js", "lib/core/home-data.js", "lib/core/store.js"]);

export function homeCacheViolations(file, source) {
	if (!owners.has(file)) return [];
	const tree = parse(source, { ecmaVersion: "latest", sourceType: "module", loc: true });
	const aliases = new Map();
	const errors = [];
	function visit(node, owner) {
		if (!node?.type) return;
		if (node.type === "ImportSpecifier") aliases.set(node.local.name, node.imported.name);
		const scope = /Function/.test(node.type) ? node.id?.name || owner || "<callback>" : owner;
		function flag(message) {
			errors.push(`${file}:${node.loc.start.line} ${message}`);
		}
		if (node.type === "CallExpression") {
			const name = node.callee.name ?? node.callee.property?.name ?? node.callee.property?.value;
			const call = aliases.get(name) ?? name;
			if (!scope && file === "views/home.js" && call === "t") flag("translate Home labels at render time");
			if (call === "personalToolsCacheSet" && file !== "lib/core/home-data.js") {
				flag("project base cards only in the account reader");
			}
			if (
				["getItem", "setItem"].includes(call) &&
				(/personal|ownTools/i.test(scope) ||
					String(node.arguments[0]?.value).startsWith("toolhub-personal-tools:"))
			) {
				flag("keep private Home cards out of persistent storage");
			}
			if (scope === "fetchPersonalTools" && ["readTool", "applyToolOverlay"].includes(call)) {
				flag("capture base records before applying local drafts");
			}
			if (call === "normalizeTool" && /personal|ownTools/i.test(scope)) {
				flag("read account cards without publishing to INDEX");
			}
			if (["seedListMemberships", "seedEvolvedSummaries"].includes(call) && node.arguments.length < 2) {
				flag("seed Home signals with the source timestamp");
			}
			if (call === "set" && /personal/i.test(scope)) {
				const value = node.arguments[1];
				if (value?.name === "model" || value?.properties?.some((p) => p.key?.name === "model")) {
					flag("recompute favorites and signals on every Home render");
				}
			}
		}
		for (const key of VisitorKeys[node.type]) {
			const children = node[key];
			for (const item of Array.isArray(children) ? children : [children]) visit(item, scope);
		}
	}
	visit(tree);
	return errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) checkBrowserFiles(homeCacheViolations);

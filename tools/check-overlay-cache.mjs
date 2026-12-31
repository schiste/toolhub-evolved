// SPDX-License-Identifier: GPL-3.0-or-later
import { pathToFileURL } from "node:url";
import { parse, VisitorKeys } from "espree";
import { checkBrowserFiles } from "./browser-sources.mjs";

// A PUT replaces an entire collection. Only a successful pull can grant that
// permission, and only the submitted version can be marked clean afterwards.
function checksBaseline(test) {
	if (test.type === "LogicalExpression" && test.operator === "&&") {
		return checksBaseline(test.left) || checksBaseline(test.right);
	}
	return test.callee?.property?.name === "has" && test.callee.object.name === "hydrated";
}

export function overlayCacheViolations(file, source) {
	const sync = file === "lib/core/serversync.js";
	if (!sync && !/DEMO_NS|thdemo:|clearAll|localStorage.*clear/.test(source)) return [];
	const tree = parse(source, { ecmaVersion: "latest", sourceType: "module", loc: true });
	const errors = [];
	function visit(node, parent, guarded, grandparent) {
		if (!node?.type) return;
		const flag = (reason) => errors.push(`${file}:${node.loc.start.line} ${reason}`);
		const root = node.name === "DEMO_NS";
		const literal = node.type === "TemplateElement" ? node.value.cooked : node.value;
		if (root || (typeof literal === "string" && literal.startsWith("thdemo:"))) {
			const declaration = parent.type === "VariableDeclarator" && parent.id.name === "DEMO_NS";
			const scoped =
				root &&
				parent.type === "TemplateLiteral" &&
				/^v\d+:$/.test(parent.quasis[1]?.value.cooked) &&
				parent.expressions[1]?.callee?.name === "encodeURIComponent" &&
				parent.expressions[1].arguments[0]?.name === "username";
			if (parent.type !== "ExportSpecifier" && !declaration && !scoped) {
				flag("keep unowned legacy overlays inactive and scope storage by account");
			}
		}
		const member = node.callee?.property;
		const method = member?.name ?? member?.value;
		const target = node.callee?.object?.name;
		if (
			(target === "localStorage" && method === "clear") ||
			(target === "demoStore" && method === "clearAll" && file !== "views/account-settings.js")
		) {
			flag("reserve overlay erasure for explicit account deletion");
		}
		if (sync) {
			if (target === "demoStore" && method === "set") flag("merge pending changes during hydration");
			if (node.callee?.name === "push" && !guarded) flag("require a hydrated collection before pushing");
			if (
				node.callee?.name === "backendPutJson" &&
				(parent.type !== "AwaitExpression" || grandparent.type === "ExpressionStatement")
			) {
				flag("inspect the PUT outcome before acknowledging a local version");
			}
		}
		for (const key of VisitorKeys[node.type]) {
			const child = node[key];
			const allowed =
				guarded || (node.type === "IfStatement" && key === "consequent" && checksBaseline(node.test));
			if (Array.isArray(child)) for (const item of child) visit(item, node, allowed, parent);
			else visit(child, node, allowed, parent);
		}
	}
	visit(tree, null, false);
	return errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	checkBrowserFiles(overlayCacheViolations);
}

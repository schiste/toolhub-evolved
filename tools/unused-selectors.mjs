// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import selectorParser from "postcss-selector-parser";
import stylelint from "stylelint";

const ruleName = "toolhub/no-unused-style";
const messages = stylelint.utils.ruleMessages(ruleName, {
	unused: (name) => `No markup reference for .${name}`,
	token: (name) => `No consumer for ${name}`
});

// The digest endpoint emits markup that never appears in browser source.
// Index words once per lint run, including dynamic prefixes like toast--.
function references() {
	const files = readdirSync("public_html", { recursive: true })
		.filter((file) => /\.(?:html|js|css)$/.test(file))
		.map((file) => join("public_html", file));
	files.push("proxy/backend/digests.py");
	const words = new Set();
	const tokens = new Set();
	for (const file of files) {
		const source = readFileSync(file, "utf8");
		if (file.endsWith(".css")) {
			for (const match of source.matchAll(/var\(\s*(--[\w-]+)/g)) tokens.add(match[1]);
		} else {
			for (const word of source.match(/[\w-]+/g) ?? []) words.add(word);
		}
	}
	return { words, tokens };
}

// TOKENS.md reserves these public aliases for legacy consumers.
const aliases = new Set(
	"white base10 base20 base30 base80 base90 base95 accent accent-hover accent90 yellow30 radius".split(" ")
);
let index;
function rule(enabled) {
	return (root, result) => {
		if (!enabled) return;
		index ??= references();
		const { words, tokens } = index;
		if (root.source.input.file?.endsWith("/tokens.css")) {
			root.walkDecls(/^--/, (node) => {
				const { prop } = node;
				if (tokens.has(prop) || words.has(prop) || aliases.has(prop.slice(2))) return;
				stylelint.utils.report({ ruleName, result, node, message: messages.token(prop) });
			});
		}
		root.walkRules((node) => {
			selectorParser((selectors) => {
				selectors.walkClasses(({ value }) => {
					if (words.has(value)) return;
					const modifier = value.indexOf("--");
					if (modifier > 0 && words.has(value.slice(0, modifier + 2))) return;
					stylelint.utils.report({ ruleName, result, node, message: messages.unused(value) });
				});
			}).processSync(node.selector);
		});
	};
}
rule.ruleName = ruleName;
rule.messages = messages;
export default stylelint.createPlugin(ruleName, rule);

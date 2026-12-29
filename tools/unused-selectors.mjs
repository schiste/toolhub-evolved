// SPDX-License-Identifier: GPL-3.0-or-later
import selectorParser from "postcss-selector-parser";
import stylelint from "stylelint";
import { hasClass, references } from "./selector-refs.mjs";

const ruleName = "toolhub/no-unused-style";
const messages = stylelint.utils.ruleMessages(ruleName, {
	unused: (name) => `No markup reference for ${name}`,
	token: (name) => `No consumer for ${name}`
});

// TOKENS.md reserves these public aliases for legacy consumers.
const aliases = new Set(
	"white base10 base20 base30 base80 base90 base95 accent accent-hover accent90 yellow30 radius".split(" ")
);
let index;
function rule(enabled) {
	return (root, result) => {
		if (!enabled) return;
		index ??= references();
		const { classes, words, tokens } = index;
		if (root.source.input.file?.endsWith("/tokens.css")) {
			root.walkDecls(/^--/, (node) => {
				const { prop } = node;
				if (tokens.has(prop) || words.has(prop) || aliases.has(prop.slice(2))) return;
				stylelint.utils.report({ ruleName, result, node, message: messages.token(prop) });
			});
		}
		root.walkRules((node) => {
			function report(name) {
				stylelint.utils.report({ ruleName, result, node, message: messages.unused(name) });
			}
			selectorParser((selectors) => {
				selectors.walkClasses(({ value }) => {
					if (!hasClass(classes, value)) report(`.${value}`);
				});
				selectors.walkAttributes(({ attribute }) => {
					if (attribute.startsWith("data-") && !words.has(attribute)) report(`[${attribute}]`);
				});
			}).processSync(node.selector);
		});
	};
}
rule.ruleName = ruleName;
rule.messages = messages;
export default stylelint.createPlugin(ruleName, rule);

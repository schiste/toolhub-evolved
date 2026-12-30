// SPDX-License-Identifier: GPL-3.0-or-later
// Only these render helpers consume normalized arrays. Wire adapters and
// lazy-detail presence detection must still distinguish absent and empty.
import { readFileSync } from "node:fs";
import { parse } from "espree";

const consumers = {
	"views/tool": ["authorInlineList", "maintainerPeople", "maintainerListMarkup", "technologyLabels"],
	"views/workers": ["sparkline"],
	"views/graph": ["graphFacetValues"],
	"lib/organisms/force-graph": ["matchesFilters"],
	"lib/organisms/tool-card": ["relationshipPeople"],
	"lib/molecules/tool-health-summary": [
		"includedDimensions",
		"dimensionsList",
		"healthScoreTooltip",
		"healthScorePanel",
		"sourceHealthBreakdown"
	]
};

for (const [file, names] of Object.entries(consumers)) {
	const path = `public_html/${file}.js`;
	const source = readFileSync(path, "utf8");
	function inspect(node, parentScope = "") {
		if (!node || typeof node !== "object") return;
		const scope = node.type === "FunctionDeclaration" ? node.id.name : parentScope;
		if (node.type === "CallExpression" && names.includes(scope)) {
			const callee = node.callee;
			const arg = node.arguments[0];
			const field = arg?.type === "ChainExpression" ? arg.expression : arg;
			// Only the outer unresolvedAttributions list has been normalized.
			if (
				(callee.name === "isJsonArray" ||
					(callee.object?.name === "Array" && callee.property?.name === "isArray")) &&
				!(scope === "maintainerListMarkup" && field?.property?.name === "relationshipTypes")
			) {
				console.error(`${path}:${node.loc.start.line} ${scope} rechecks an array normalized at ingress`);
				process.exitCode = 1;
			}
		}
		for (const [key, value] of Object.entries(node)) {
			if (key !== "loc") inspect(value, scope);
		}
	}
	inspect(parse(source, { ecmaVersion: "latest", sourceType: "module", loc: true }));
}

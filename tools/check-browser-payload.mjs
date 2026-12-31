// SPDX-License-Identifier: GPL-3.0-or-later
import { pathToFileURL } from "node:url";
import { parse, VisitorKeys } from "espree";
import { checkBrowserFiles } from "./browser-sources.mjs";

const homeLoaders = new Set(["enrichHomeTools", "composedHomeModel", "homeSectionsModel"]);
const listLoaders = new Set(["publicLists", "searchListCandidates"]);

function nameOf(node) {
	return node?.name ?? node?.property?.name ?? node?.property?.value;
}

// Only the displayed slices of the two ranked grids need summaries.
function unboundedHomeRows(node) {
	if (node?.type === "ArrayExpression") return node.elements.some((item) => unboundedHomeRows(item));
	if (node?.type === "SpreadElement") return unboundedHomeRows(node.argument);
	return ["featured", "recentTools", "mostListed"].includes(nameOf(node));
}

function usesCardSelector(value) {
	if (nameOf(value.callee) !== "map") return false;
	const selector = value.arguments[0];
	return nameOf(selector?.body?.callee ?? selector) === "personalToolCard";
}

function isHover(call, event) {
	return (
		call === "onHover" ||
		(call === "addEventListener" && ["mouseenter", "mouseover", "pointerenter", "pointerover"].includes(event))
	);
}

export function browserPayloadViolations(file, source) {
	// Parse modules with a catalog request, a projection owner, or a full
	// detail call in a listing. Most views never ask for these records.
	const listing = file.startsWith("views/") && file !== "views/tool.js";
	const detail = /^views\/(?:home|lists|search|authors)\.js$/.test(file);
	const search = /["']\/search\/tools\/["']|\(\s*`\/search\/tools\/`/.test(source);
	const projection =
		/\b(?:hydrateHealthPopovers|cardSearchParams|function\s+(?:personalToolsCacheSet|personalToolCard|publicLists|searchListCandidates|enrichHomeTools|composedHomeModel|homeSectionsModel))\b/.test(
			source
		);
	const full =
		listing && /\battachEvolvedSummaries\b/.test(source) && /SUMMARY_VIEW_FULL|["'`]full["'`]/.test(source);
	if (!search && !projection && !full && !(detail && /\bgetTool\b/.test(source))) return [];
	const tree = parse(source, { ecmaVersion: "latest", sourceType: "module" });
	const errors = [];
	const aliases = new Map();
	for (const item of tree.body) {
		if (item.type !== "ImportDeclaration") continue;
		for (const spec of item.specifiers) {
			if (spec.imported) aliases.set(spec.local.name, spec.imported.name);
		}
	}
	const resolve = (node) => aliases.get(nameOf(node)) ?? nameOf(node);
	const params = new Map();
	function cardQuery(node, scope) {
		if (resolve(node?.callee) === "cardSearchParams") return true;
		if (resolve(node?.callee) === "fromEntries") return resolve(node.arguments[0]?.callee) === "cardSearchParams";
		const fields =
			node?.type === "ObjectExpression"
				? new Map(node.properties.map((p) => [p.key?.name ?? p.key?.value, p.value?.value]))
				: params.get(scope)?.get(node?.name);
		return fields?.get("include_facets") === "false" && fields?.get("view") === "card";
	}
	function checkCall(node, scope, call, flag) {
		const [rows, options] = node.arguments;
		if (call === "set" && node.callee.object?.name && rows?.type === "Literal") {
			if (!params.has(scope)) params.set(scope, new Map());
			const local = params.get(scope);
			const variable = node.callee.object.name;
			if (!local.has(variable)) local.set(variable, new Map());
			local.get(variable).set(rows.value, options?.value);
		}
		const path =
			rows?.type === "TemplateLiteral" && rows.expressions.length === 0
				? rows.quasis[0].value.cooked
				: rows?.value;
		if (["apiGet", "paginate"].includes(call) && path === "/search/tools/" && !cardQuery(options, scope)) {
			flag("use cardSearchParams to omit unused catalog detail and facets");
		}
		if (
			listLoaders.has(scope) &&
			["normalizeTool", "normalizeList"].includes(call === "map" ? resolve(rows) : call)
		) {
			flag("project list labels and counts without indexing full records");
		}
		if (call === "hydrateHealthPopovers" && (!rows || nameOf(rows) === "document")) {
			flag("hydrate only the opened health disclosure");
		}
		if (call === "attachEvolvedSummaries") {
			if (homeLoaders.has(scope) && unboundedHomeRows(rows)) {
				flag("select displayed home cards before fetching summaries");
			}
			const view = options?.properties?.find((p) => (p.key?.name ?? p.key?.value) === "view")?.value;
			if (listing && (view?.value === "full" || resolve(view) === "SUMMARY_VIEW_FULL")) {
				flag("request card summaries for listings");
			}
		}
		if (call === "getTool" && detail) {
			flag("keep individual detail reads out of list views");
		}
	}
	function visit(node, owner) {
		if (!node?.type) return;
		const scope = node.type === "FunctionDeclaration" ? node.id?.name : owner;
		function flag(message) {
			const line = source.slice(0, node.start).split("\n").length;
			errors.push(`${file}:${line} ${message}`);
		}
		if (
			scope === "personalToolsCacheSet" &&
			node.type === "Property" &&
			(node.key.name ?? node.key.value) === "tools" &&
			!usesCardSelector(node.value)
		) {
			flag("select personalToolCard fields before persisting account tools");
		}
		if (
			scope === "personalToolCard" &&
			["SpreadElement", "ReturnStatement"].includes(node.type) &&
			node.argument?.name === "tool"
		) {
			flag("keep full records out of the personal card projection");
		}
		if (node.type === "CallExpression") {
			const call = resolve(node.callee);
			if (isHover(call, node.arguments[0]?.value)) return;
			checkCall(node, scope, call, flag);
		}
		if (node.type === "ReturnStatement" && scope === "cardSearchParams" && !cardQuery(node.argument, scope)) {
			flag("set view=card and include_facets=false in cardSearchParams");
		}
		for (const key of VisitorKeys[node.type]) {
			const child = node[key];
			if (Array.isArray(child)) for (const item of child) visit(item, scope);
			else visit(child, scope);
		}
	}
	visit(tree);
	return errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	checkBrowserFiles(browserPayloadViolations);
}

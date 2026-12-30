// SPDX-License-Identifier: GPL-3.0-or-later
import { isJsonArray, isJsonRecord } from "../lib/core/json.js";
import { esc } from "../lib/core/dom.js";
import { backendGetJson } from "../lib/core/api.js";
import { t } from "../lib/core/i18n.js";
import { hasContext } from "../lib/core/signals.js";
import { button, iconButton } from "../lib/atoms/button.js";
import { communityColors, forceGraph } from "../lib/organisms/force-graph.js";
import { openQuickView } from "../lib/organisms/quickview.js";
import { loadingRegion, skeletonBlock } from "../lib/molecules/skeleton.js";

/* Split out of organisms.css; the router preloads it alongside this module. */
export const STYLESHEET = "/styles/graph.css";

/** @type {[number, ...number[]]} */
const GRAPH_LIMITS = [250, 500, 1000, 2000, 4000];
const GRAPH_GROUPINGS = [
	"similarity",
	"language",
	"project",
	"task",
	"use_case",
	"tool_type",
	"technology",
	"platform"
];

/** @returns {{ limit: number, groupBy: string }} */
function graphRequestState() {
	const params = new URLSearchParams(location.search);
	const requestedLimit = Number(params.get("limit"));
	const limit = GRAPH_LIMITS.includes(requestedLimit) ? requestedLimit : GRAPH_LIMITS[0];
	const requestedGroup = params.get("groupBy") || "";
	const groupBy = GRAPH_GROUPINGS.includes(requestedGroup) ? requestedGroup : "similarity";
	return { limit, groupBy };
}

/** @param {{ limit: number, groupBy: string }} state */
function graphRequestUrl(state) {
	return `/v1/graph/?limit=${encodeURIComponent(String(state.limit))}&groupBy=${encodeURIComponent(state.groupBy)}`;
}

/**
 * @import {FGData} from "../lib/organisms/force-graph-model.js"
 * @typedef {{id:string|number,label:string,size:number}} LegendEntry
 * @typedef {{id:string,covered:number,total:number,enabled:boolean}} GroupCoverage
 * @typedef {object} GraphPayload
 * @property {NonNullable<FGData["nodes"]>} nodes
 * @property {NonNullable<FGData["edges"]>} edges
 * @property {LegendEntry[]} [communityMeta]
 * @property {LegendEntry[]} [groupMeta]
 * @property {GroupCoverage[]} [groupingMeta]
 * @property {boolean|number} [truncated] The server reports the omitted count. Also accept flag-only responses.
 * @property {string} [groupBy]
 * @property {"clustered"|"force"} [layout]
 */

/** @param {unknown} value */
function groupId(value) {
	return typeof value === "string" || Number.isFinite(value);
}

/** @param {unknown} value */
function count(value) {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** @param {unknown} rows */
function validLegend(rows) {
	return (
		rows === undefined ||
		(isJsonArray(rows) &&
			rows.every(
				(row) => isJsonRecord(row) && groupId(row.id) && typeof row.label === "string" && count(row.size)
			))
	);
}

/** @param {unknown} rows */
function validCoverage(rows) {
	return (
		rows === undefined ||
		(isJsonArray(rows) &&
			rows.every(
				(row) =>
					isJsonRecord(row) &&
					typeof row.id === "string" &&
					count(row.total) &&
					count(row.covered) &&
					typeof row.enabled === "boolean"
			))
	);
}

/** @param {Record<string,unknown>} node */
function validNode(node) {
	return (
		(node.title === undefined || typeof node.title === "string") &&
		[node.group, node.community].every((value) => value === undefined || groupId(value)) &&
		[node.center, node.fits, node.pinned].every((value) => value === undefined || typeof value === "boolean") &&
		[node.weight, node.score, node.x, node.y, node.vx, node.vy].every(
			(value) => value === undefined || Number.isFinite(value)
		) &&
		[node.projects, node.languages].every(
			(items) => items === undefined || (isJsonArray(items) && items.every((value) => typeof value === "string"))
		) &&
		(node.groupValues === undefined ||
			(isJsonArray(node.groupValues) && node.groupValues.every((value) => groupId(value))))
	);
}

/**
 * Check the complete response before stopping an existing graph or replacing its filters.
 * @param {unknown} data @returns {data is GraphPayload}
 */
function validGraph(data) {
	if (!isJsonRecord(data) || !isJsonArray(data.nodes) || !isJsonArray(data.edges)) return false;
	/** @type {Set<string>} */
	const ids = new Set();
	for (const node of data.nodes) {
		if (
			!isJsonRecord(node) ||
			typeof node.id !== "string" ||
			!node.id ||
			ids.has(node.id) ||
			(node.index !== undefined && node.index !== ids.size) ||
			!validNode(node)
		) {
			return false;
		}
		ids.add(node.id);
	}
	return (
		data.edges.every(
			(edge) =>
				isJsonRecord(edge) &&
				typeof edge.source === "string" &&
				typeof edge.target === "string" &&
				(edge.weight === undefined || Number.isFinite(edge.weight))
		) &&
		validLegend(data.groupMeta) &&
		validLegend(data.communityMeta) &&
		validCoverage(data.groupingMeta) &&
		(data.truncated === undefined || typeof data.truncated === "boolean" || count(data.truncated)) &&
		(data.groupBy === undefined || typeof data.groupBy === "string") &&
		(data.layout === undefined || data.layout === "force" || data.layout === "clustered")
	);
}

/**
 * @param {LegendEntry[]} communityMeta
 * @returns {string}
 */
function communityLegend(communityMeta) {
	const colors = communityColors(communityMeta);
	const items = (communityMeta || []).map((community) => {
		const color = colors.get(community.id) || colors.get(String(community.id));
		return `<span class="graph__legend-item"><span class="graph__swatch" style="background: ${esc(color)}"></span><span class="graph__legend-text">${esc(community.label)} <span class="graph__legend-count">(${esc(String(community.size))})</span></span></span>`;
	});
	if (!(communityMeta || []).some((community) => community.label === "Other")) {
		items.push(
			`<span class="graph__legend-item"><span class="graph__swatch" style="background: ${esc(colors.get("other"))}"></span><span class="graph__legend-text">${t("graph.other", "Other")}</span></span>`
		);
	}
	if (hasContext()) {
		items.push(
			`<span class="graph__legend-item"><span class="graph__swatch graph__swatch--halo"></span><span class="graph__legend-text">${t("graph.fitsYou", "Fits you")}</span></span>`
		);
	}
	return items.join("");
}

/** @param {{ limit: number, groupBy: string }} state */
function graphOptions(state) {
	/** @type {Record<string, string>} */
	const groupingLabels = {
		similarity: t("graph.groupSimilarity", "Similarity only"),
		language: t("graph.groupLanguage", "Languages"),
		project: t("graph.groupProject", "Projects"),
		task: t("graph.groupTask", "Tasks"),
		use_case: t("graph.groupUseCase", "Use cases"),
		tool_type: t("graph.groupToolType", "Tool types"),
		technology: t("graph.groupTechnology", "Technology"),
		platform: t("graph.groupPlatform", "Platforms")
	};
	const limitOptions = GRAPH_LIMITS.map(
		(limit) =>
			`<option value="${limit}"${limit === state.limit ? " selected" : ""}>${limit.toLocaleString()}</option>`
	).join("");
	const groupOptions = GRAPH_GROUPINGS.map(
		(group) =>
			`<option value="${esc(group)}"${group === state.groupBy ? " selected" : ""}>${esc(groupingLabels[group])}</option>`
	).join("");
	return `<div class="graph__view-options" data-graph-view-options>
		<label class="graph__filter" for="graph-limit"><span>${esc(t("graph.nodeCount", "Tools shown"))}</span><select id="graph-limit" class="graph__select" data-graph-option="limit">${limitOptions}</select></label>
		<label class="graph__filter" for="graph-group-by"><span>${esc(t("graph.groupBy", "Pull together by"))}</span><select id="graph-group-by" class="graph__select" data-graph-option="groupBy">${groupOptions}</select></label>
	</div>`;
}

/**
 * @param {HTMLElement} graph
 * @param {GroupCoverage[]} metadata
 */
function updateGroupingOptions(graph, metadata) {
	const select = /** @type {HTMLSelectElement | null} */ (graph.querySelector('[data-graph-option="groupBy"]'));
	if (!select) return;
	const byId = new Map((metadata || []).map((item) => [item.id, item]));
	for (const option of select.options) {
		const item = byId.get(option.value);
		if (!item) continue;
		option.disabled = !item.enabled;
		option.title = item.enabled
			? ""
			: t("graph.groupCoverage", "$1 of $2 tools have this metadata", String(item.covered), String(item.total));
	}
}

function graphToolbar() {
	const zoomIn = t("graph.zoomIn", "Zoom in");
	const zoomOut = t("graph.zoomOut", "Zoom out");
	const fit = t("graph.fit", "Fit map");
	return `<div class="graph__toolbar" data-graph-controls role="toolbar" aria-label="${esc(t("graph.controls", "Map controls"))}">
		<div class="graph__toolbar-actions">
			${iconButton("add", zoomIn, { size: "sm", attrs: `data-graph-action="zoom-in" title="${esc(zoomIn)}"` })}
			${button("−", { size: "sm", cls: "graph__zoom-out", attrs: `data-graph-action="zoom-out" aria-label="${esc(zoomOut)}" title="${esc(zoomOut)}"` })}
			${button(fit, { size: "sm", icon: "convert", attrs: `data-graph-action="fit" title="${esc(fit)}"` })}
		</div>
		<span class="graph__zoom-readout" data-graph-zoom aria-live="polite">100%</span>
	</div>`;
}

/**
 * @param {Array<{ projects?: string[], languages?: string[] }>} nodes
 * @param {"projects" | "languages"} key
 * @returns {string[]}
 */
function graphFacetValues(nodes, key) {
	return [...new Set(nodes.flatMap((node) => (Array.isArray(node[key]) ? node[key] : [])))]
		.filter(Boolean)
		.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}

/** @param {Array<{ projects?: string[], languages?: string[] }>} nodes */
function graphFilters(nodes) {
	const projectLabel = t("graph.projectFilter", "Project");
	const languageLabel = t("graph.languageFilter", "Language");
	const projectOptions = graphFacetValues(nodes, "projects")
		.map((value) => `<option value="${esc(value)}">${esc(value)}</option>`)
		.join("");
	const languageOptions = graphFacetValues(nodes, "languages")
		.map((value) => `<option value="${esc(value)}">${esc(value)}</option>`)
		.join("");
	return `<div class="graph__filters" data-graph-filters role="group" aria-label="${esc(t("graph.filters", "Map filters"))}">
		<label class="graph__filter" for="graph-project-filter"><span>${esc(projectLabel)}</span><select id="graph-project-filter" class="graph__select" data-graph-filter="projects">
			<option value="">${esc(t("graph.allProjects", "All projects"))}</option>${projectOptions}
		</select></label>
		<label class="graph__filter" for="graph-language-filter"><span>${esc(languageLabel)}</span><select id="graph-language-filter" class="graph__select" data-graph-filter="languages">
			<option value="">${esc(t("graph.allLanguages", "All languages"))}</option>${languageOptions}
		</select></label>
		<span class="graph__filter-count" data-graph-filter-count aria-live="polite">${esc(
			t("graph.filterCount", "Showing $1 of $2 tools", String(nodes.length), String(nodes.length))
		)}</span>
	</div>`;
}

/**
 * The map is one large canvas, so its loading state is one shape the size of
 * the canvas rather than a composition of smaller ones.
 */
function graphLoading() {
	return loadingRegion({
		label: t("graph.loading", "Preparing the tool map"),
		className: "graph__loading-region",
		bodyClass: "graph__skeleton",
		body: skeletonBlock()
	});
}

export function viewGraph() {
	const state = graphRequestState();
	const html = `
	<div class="container page">
		<h1 class="page__title">${t("graph.toolMap", "Tool map")}</h1>
		<p class="page__intro">${t("graph.intro", "A similarity map of the most thoroughly-documented tools in the catalog. Each tool sits near others with overlapping function, scope, and audience; lines connect nearest neighbors and colors are clusters detected from those connections.")}</p>
		<div class="graph" aria-busy="true">
			${graphToolbar()}
			${graphOptions(state)}
			<div data-graph-filters hidden></div>
			<div id="graph-canvas" class="graph__canvas">${graphLoading()}</div>
			<p class="empty" data-graph-empty hidden>${t("graph.mapEmpty", "No richly documented tools are available for the map right now.")}</p>
			<p class="empty graph__filter-empty" data-graph-filter-empty hidden>${t("graph.filterEmpty", "No tools match these filters.")}</p>
			<div class="graph__legend" data-graph-legend role="group" aria-label="${t("graph.mapLegend", "Map legend")}" hidden></div>
			<p class="graph__note" data-graph-note hidden></p>
		</div>
	</div>`;
	function mount() {
		const targetNode = /** @type {HTMLElement | null} */ (document.querySelector("#graph-canvas"));
		if (!targetNode) return;
		const graphNode = targetNode.closest(".graph");
		if (!(graphNode instanceof HTMLElement)) return;
		const target = targetNode;
		const graph = graphNode;
		/** @type {ReturnType<typeof forceGraph> | null} */
		let currentHandle = null;
		let currentState = state;
		let requestId = 0;

		/** @param {unknown} next @param {{ limit: number, groupBy: string }} nextState @param {boolean} updateUrl */
		function showPayload(next, nextState, updateUrl) {
			if (!validGraph(next)) throw new Error("Invalid graph payload");
			currentHandle?.stop();
			updateGroupingOptions(graph, next.groupingMeta || []);
			const currentFilters = graph.querySelector("[data-graph-filters]");
			if (currentFilters) currentFilters.outerHTML = graphFilters(next.nodes);
			const legend = /** @type {HTMLElement | null} */ (graph.querySelector("[data-graph-legend]"));
			if (legend) {
				legend.innerHTML = communityLegend(next.groupMeta || next.communityMeta || []);
				legend.hidden = next.nodes.length === 0;
			}
			const note = /** @type {HTMLElement | null} */ (graph.querySelector("[data-graph-note]"));
			if (note) {
				note.textContent = next.truncated
					? t("graph.truncatedNote", "Showing the $1 best-documented tools.", String(next.nodes.length))
					: "";
				note.hidden = !next.truncated;
			}
			const empty = /** @type {HTMLElement | null} */ (graph.querySelector("[data-graph-empty]"));
			if (empty) empty.hidden = next.nodes.length > 0;
			if (next.nodes.length > 0) {
				currentHandle = forceGraph(target, next, { onSelect: openQuickView, height: 560 });
				target.forceGraphHandle = currentHandle;
			} else {
				target.innerHTML = "";
				currentHandle = null;
				target.forceGraphHandle = null;
			}
			graph.removeAttribute("aria-busy");
			if (updateUrl) {
				const url = new URL(location.href);
				url.searchParams.set("limit", String(nextState.limit));
				url.searchParams.set("groupBy", nextState.groupBy);
				history.replaceState(history.state, "", `${url.pathname}${url.search}${url.hash}`);
			}
		}

		/** @param {{ limit: number, groupBy: string }} nextState @param {boolean} updateUrl */
		async function load(nextState, updateUrl) {
			const id = ++requestId;
			graph.setAttribute("aria-busy", "true");
			try {
				const next = await backendGetJson(graphRequestUrl(nextState));
				if (id !== requestId) return;
				showPayload(next, nextState, updateUrl);
			} catch {
				if (id !== requestId) return;
				graph.removeAttribute("aria-busy");
				if (!currentHandle) {
					target.innerHTML = `<div class="graph__loading graph__loading--error" role="alert"><span>${esc(t("graph.loadError", "The tool map could not be loaded."))}</span>${button(t("graph.retry", "Try again"), { size: "sm", attrs: 'data-graph-action="retry"' })}</div>`;
				}
			}
		}

		graph.addEventListener("click", (event) => {
			const action = /** @type {HTMLElement | null} */ (
				/** @type {Element | null} */ (event.target)?.closest("[data-graph-action]")
			)?.dataset.graphAction;
			if (action === "zoom-in") currentHandle?.zoomIn();
			if (action === "zoom-out") currentHandle?.zoomOut();
			if (action === "fit") currentHandle?.fitView();
			if (action === "retry") void load(currentState, false);
		});
		graph.addEventListener("change", (event) => {
			const option = /** @type {HTMLSelectElement | null} */ (
				/** @type {Element | null} */ (event.target)?.closest("select[data-graph-option]")
			);
			if (option) {
				const nextState = {
					limit: option.dataset.graphOption === "limit" ? Number(option.value) : currentState.limit,
					groupBy: option.dataset.graphOption === "groupBy" ? option.value : currentState.groupBy
				};
				if (!GRAPH_LIMITS.includes(nextState.limit) || !GRAPH_GROUPINGS.includes(nextState.groupBy)) return;
				currentState = nextState;
				void load(nextState, true);
				return;
			}
			const filterControls = graph.querySelector("[data-graph-filters]");
			const select = /** @type {HTMLSelectElement | null} */ (
				/** @type {Element | null} */ (event.target)?.closest("select[data-graph-filter]")
			);
			if (!select || !filterControls) return;
			const projects = /** @type {HTMLSelectElement | null} */ (
				filterControls.querySelector('[data-graph-filter="projects"]')
			)?.value;
			const languages = /** @type {HTMLSelectElement | null} */ (
				filterControls.querySelector('[data-graph-filter="languages"]')
			)?.value;
			currentHandle?.setFilters({ projects: projects || "", languages: languages || "" });
		});
		// Tear the graph down on navigation rather than leaving the canvas to be
		// discovered as detached. The rAF loop only checks containment while it is
		// still animating, so a settled graph used to rely entirely on
		// force-graph's document-wide observer to notice the view being replaced.
		// This is the same teardown hook the issue drawer and command palette use.
		document.addEventListener("toolhub:route-render-start", () => {
			currentHandle?.stop();
			currentHandle = null;
		});
		void load(state, false);
	}
	return { title: t("graph.docTitle", "Tool map — Toolhub"), html, mount, styles: [STYLESHEET] };
}

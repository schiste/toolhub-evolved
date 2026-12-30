// SPDX-License-Identifier: GPL-3.0-or-later
import { backendGetJson } from "./api.js";
import { isJsonArray, isJsonRecord } from "./json.js";

/** @param {{ limit: number, groupBy: string }} state */
function graphRequestUrl(state) {
	return `/v1/graph/?limit=${encodeURIComponent(String(state.limit))}&groupBy=${encodeURIComponent(state.groupBy)}`;
}

/**
 * @typedef {{id:string,title?:string, projects?:string[], languages?:string[], group?:string|number, community?:string|number, groupValues?:(string|number)[], center?:boolean, fits?:boolean, pinned?:boolean, weight?:number, score?:number, index?:number,x?:number,y?:number,vx?:number,vy?:number}} GraphNode
 * @typedef {{id:string|number,label:string,size:number}} LegendEntry
 * @typedef {{id:string,covered:number,total:number,enabled:boolean}} GroupCoverage
 * @typedef {object} GraphPayload
 * @property {GraphNode[]} nodes
 * @property {Array<{source:string,target:string,weight?:number}>} edges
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

/** @param {{limit:number,groupBy:string}} state @param {AbortSignal} [signal] */
export async function fetchToolGraph(state, signal) {
	const data = await backendGetJson(graphRequestUrl(state), signal);
	if (!validGraph(data)) throw new Error("Invalid graph payload");
	return data;
}

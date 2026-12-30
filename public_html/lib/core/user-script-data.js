// SPDX-License-Identifier: GPL-3.0-or-later
import { isJsonArray, isJsonRecord } from "./json.js";

/**
 * @typedef {{wiki:string, pages?:number, active?:number, archive?:number, sweepsCompleted?:number, enumerated?:boolean, sweptAt?:string|null, currentTo?:string|null, computedAt?:string|null}} Coverage
 * @typedef {{title:string,owner:string,wiki?:string,basename?:string,demand?:number,instances?:number,position?:number}} ScriptRow
 * @typedef {{title:string,relation:string}} Member
 */

/** @param {unknown} value */
function optionalCount(value) {
	return value === undefined || (typeof value === "number" && Number.isSafeInteger(value) && value >= 0);
}

/** @param {unknown} value @returns {value is Coverage} */
function isCoverage(value) {
	return (
		isJsonRecord(value) &&
		typeof value.wiki === "string" &&
		[value.pages, value.active, value.archive, value.sweepsCompleted].every((item) => optionalCount(item)) &&
		(value.enumerated === undefined || typeof value.enumerated === "boolean") &&
		[value.sweptAt, value.currentTo, value.computedAt].every(
			(date) => date === null || date === undefined || typeof date === "string"
		)
	);
}

/** @param {unknown} value @returns {value is ScriptRow} */
function isRow(value) {
	return (
		isJsonRecord(value) &&
		typeof value.title === "string" &&
		typeof value.owner === "string" &&
		(value.wiki === undefined || typeof value.wiki === "string") &&
		(value.basename === undefined || typeof value.basename === "string") &&
		[value.demand, value.instances, value.position].every((item) => optionalCount(item))
	);
}

/** @param {unknown} value @returns {value is Member} */
function isMember(value) {
	return isJsonRecord(value) && typeof value.title === "string" && typeof value.relation === "string";
}

/** @param {Record<string,unknown>} data */
export function readWikis(data) {
	if (!isJsonArray(data.results) || !data.results.every((row) => isCoverage(row))) {
		throw new TypeError("Invalid wiki roster");
	}
	return data.results;
}

/** @param {Record<string,unknown>} data */
export function readCoverage(data) {
	if (data.coverage === null || data.coverage === undefined) return null;
	if (!isCoverage(data.coverage)) throw new TypeError("Invalid wiki coverage");
	return data.coverage;
}

/** @param {Record<string,unknown>} data */
export function readDirectory(data) {
	if (!isJsonArray(data.results) || !data.results.every((row) => isRow(row)) || !optionalCount(data.total)) {
		throw new TypeError("Invalid script directory");
	}
	return { results: data.results, total: Number(data.total || data.results.length) };
}

/** @param {Record<string,unknown>} data */
export function readScript(data) {
	const members = data.members ?? [];
	if (!isRow(data) || !isJsonArray(members) || !members.every((member) => isMember(member))) {
		throw new TypeError("Invalid script detail");
	}
	return { ...data, members };
}

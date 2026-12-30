// SPDX-License-Identifier: GPL-3.0-or-later
import { isJsonArray, isJsonRecord } from "./json.js";
import { DEMO_KEYS } from "./store.js";

/** @param {unknown} value */
export function readSession(value) {
	if (!isJsonRecord(value) || value.authenticated !== true) return null;
	const { username = "", csrf = "", officialWrites = true } = value;
	if (typeof username !== "string" || typeof csrf !== "string") return null;
	// Older servers omit officialWrites. Only a boolean may override that default.
	return { username, csrf, officialWrites: officialWrites === true && csrf.length > 0 };
}

/** @param {unknown} value @returns {value is string[]} */
function isStringList(value) {
	return isJsonArray(value) && value.every((item) => typeof item === "string");
}

/** @param {unknown} item */
function isOverlayRow(item) {
	return isJsonRecord(item) && (item.viewerOwned === undefined || typeof item.viewerOwned === "boolean");
}

/** @param {string} key @param {unknown} value */
export function validOverlayValue(key, value) {
	switch (key) {
		case DEMO_KEYS.favorites:
			return isStringList(value);
		case DEMO_KEYS.lists:
			return (
				isJsonArray(value) &&
				value.every(
					(row) =>
						isJsonRecord(row) &&
						typeof row.id === "string" &&
						typeof row.title === "string" &&
						isStringList(row.tools)
				)
			);
		case DEMO_KEYS.crawlerUrls:
			return isJsonArray(value) && value.every((row) => isJsonRecord(row) && typeof row.url === "string");
		case DEMO_KEYS.revisions:
		case DEMO_KEYS.auditlogs:
			return isJsonArray(value) && value.every(isJsonRecord);
		case DEMO_KEYS.toolNew:
		case DEMO_KEYS.toolEdits:
		case DEMO_KEYS.toolAnnos:
			return isJsonRecord(value) && Object.values(value).every((item) => isOverlayRow(item));
		default:
			return false;
	}
}

/**
 * @typedef {Record<string, unknown> & {title?: string, description?: string, tools?: string[], url?: string, officialId?: number, localId?: number}} LocalWrite
 * @typedef {Record<string, unknown> & {local?: LocalWrite | null, toolhub?: { id?:unknown } | null, lastError?: string | null, item?: Record<string,unknown> | null}} WriteReply
 * @typedef {{challengeId:string,challenge:string}} AccountChallenge
 * @typedef {{canonicalPayload:string,canonicalPayloadBase64:string,signatureMetadata:object,signedToolinfoPreview:object}} SigningPayload
 * @typedef {{number: number|string, url:string}} PublishedIssue
 * @typedef {{challenge?:Record<string,unknown> | null}} OwnershipChallenge
 */

/** @param {unknown} value @returns {value is LocalWrite} */
function isLocalWrite(value) {
	return (
		isJsonRecord(value) &&
		["title", "description", "url"].every((key) => value[key] === undefined || typeof value[key] === "string") &&
		["officialId", "localId"].every((key) => value[key] === undefined || Number.isSafeInteger(value[key])) &&
		(value.tools === undefined || isStringList(value.tools))
	);
}

/** @param {unknown} value @returns {value is WriteReply} */
function isWriteReply(value) {
	return (
		isJsonRecord(value) &&
		(value.local === null || value.local === undefined || isLocalWrite(value.local)) &&
		(value.lastError === null || value.lastError === undefined || typeof value.lastError === "string") &&
		(value.item === null || value.item === undefined || isJsonRecord(value.item)) &&
		(value.toolhub === undefined || typeof value.toolhub === "object")
	);
}

/** @param {string} path @param {WriteReply} reply */
function validRouteReply(path, reply) {
	switch (path) {
		case "/v1/issue-reports/":
			return (
				typeof reply.url === "string" &&
				(typeof reply.number === "string" || Number.isSafeInteger(reply.number))
			);
		case "/v1/me/account-links/toolforge/challenges/":
			return typeof reply.challengeId === "string" && typeof reply.challenge === "string";
		case "/v1/toolinfo/ownership-challenges/":
			return reply.challenge === null || reply.challenge === undefined || isJsonRecord(reply.challenge);
		case "/v1/toolinfo/signing-payload/":
			return (
				typeof reply.canonicalPayload === "string" &&
				typeof reply.canonicalPayloadBase64 === "string" &&
				isJsonRecord(reply.signatureMetadata) &&
				isJsonRecord(reply.signedToolinfoPreview)
			);
		default:
			return true;
	}
}

/** @param {string} path @param {unknown} value */
export function readWriteReply(path, value) {
	if (
		value === null &&
		path !== "/v1/me/account-links/toolforge/challenges/" &&
		path !== "/v1/toolinfo/signing-payload/"
	) {
		return null;
	}
	if (!isWriteReply(value) || !validRouteReply(path, value)) throw new Error("Invalid server response");
	return value;
}

// SPDX-License-Identifier: GPL-3.0-or-later
import { backendGetJson } from "./api.js";
import { isJsonArray, isJsonRecord } from "./json.js";
import { officialWrite, serverWrite } from "./serversync.js";

/** @param {string} url */
export function registerCrawlerUrl(url) {
	return officialWrite("POST", "/v1/write/crawler/urls/", { url });
}

/** @param {string} localId */
export function retryCrawlerRegistration(localId) {
	return officialWrite("POST", `/v1/write/crawler/urls/${encodeURIComponent(localId)}/retry/`);
}

/** @param {string} officialId */
export function unregisterCrawlerUrl(officialId) {
	return officialWrite("DELETE", `/v1/write/crawler/urls/${officialId}/`);
}

/** @param {string} localId */
export function discardCrawlerFallback(localId) {
	return officialWrite("DELETE", `/v1/write/crawler/urls/${localId}/fallback/`);
}

/** @param {string} url */
export function discoverToolinfo(url) {
	return serverWrite("POST", "/v1/crawler/toolinfo-discovery/", { url });
}

/** @param {string} toolName @param {string} toolinfoUrl */
export function startOwnershipChallenge(toolName, toolinfoUrl) {
	return serverWrite("POST", "/v1/toolinfo/ownership-challenges/", { toolName, toolinfoUrl });
}

/** @param {string} id */
export function verifyOwnershipChallenge(id) {
	return serverWrite("POST", `/v1/toolinfo/ownership-challenges/${encodeURIComponent(id)}/verify/`);
}

/** @param {AbortSignal} [signal] */
export async function recentCrawlerRuns(signal) {
	const data = await backendGetJson("/v1/crawler/runs/", signal);
	return isJsonArray(data?.results) ? data.results.filter(isJsonRecord) : [];
}

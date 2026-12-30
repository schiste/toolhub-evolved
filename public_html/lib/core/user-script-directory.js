// SPDX-License-Identifier: GPL-3.0-or-later
import { isJsonRecord } from "./json.js";
import { apiGetResponse } from "./api.js";
import { readWikis, readCoverage, readDirectory, readScript } from "./user-script-data.js";

export const USER_SCRIPT_PAGE_SIZE = 25;

/**
 * Read a directory endpoint keeping the failure body.
 *
 * A folded page answers 404 with the entry it was filed under, which is the
 * most useful thing this view can say about it — so a reader that discards
 * non-2xx bodies would throw away the answer along with the status.
 * @param {string} path
 * @param {AbortSignal} [signal]
 */
async function readJson(path, signal) {
	const { response, body: data } = await apiGetResponse(path, { signal }, "json");
	if (!isJsonRecord(data) || (!response.ok && response.status && response.status !== 404)) {
		throw new TypeError("Invalid userscript response");
	}
	return { ok: response.ok, data };
}

/** @param {AbortSignal} [signal] */
export async function wikiRoster(signal) {
	const listing = await readJson("/v1/userscripts/wikis/", signal);
	if (!listing.ok) throw new TypeError("Wiki roster unavailable");
	return readWikis(listing.data);
}

/** @param {{wiki:string,script:string}} state @param {AbortSignal} [signal] */
export async function scriptPage(state, signal) {
	const response = await readJson(
		`/v1/userscripts/script/?wiki=${encodeURIComponent(state.wiki)}&title=${encodeURIComponent(state.script)}`,
		signal
	);
	const coverage = readCoverage(response.data);
	const filedUnder = typeof response.data.filedUnder === "string" ? response.data.filedUnder : "";
	return { coverage, filedUnder, script: response.ok ? readScript(response.data) : null };
}

/** @param {{wiki:string,tier:string,owner:string,page:number}} state @param {AbortSignal} [signal] */
export async function directoryPage(state, signal) {
	const offset = (state.page - 1) * USER_SCRIPT_PAGE_SIZE;
	const wikiParam = state.wiki ? `wiki=${encodeURIComponent(state.wiki)}&` : "";
	const response = await readJson(
		`/v1/userscripts/directory/?${wikiParam}tier=${encodeURIComponent(state.tier)}&owner=${encodeURIComponent(state.owner)}&limit=${USER_SCRIPT_PAGE_SIZE}&offset=${offset}`,
		signal
	);
	return { coverage: readCoverage(response.data), listing: response.ok ? readDirectory(response.data) : null };
}

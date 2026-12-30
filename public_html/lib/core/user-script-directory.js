// SPDX-License-Identifier: GPL-3.0-or-later
import { isJsonRecord } from "./json.js";
import { fetchRead } from "./api.js";
import { readWikis, readCoverage, readDirectory, readScript } from "./user-script-data.js";

export const USER_SCRIPT_PAGE_SIZE = 25;

/**
 * Read a directory endpoint keeping the failure body.
 *
 * A folded page answers 404 with the entry it was filed under, which is the
 * most useful thing this view can say about it — so a reader that discards
 * non-2xx bodies would throw away the answer along with the status.
 * @param {string} path
 */
async function readJson(path) {
	const response = await fetchRead(path, { headers: { Accept: "application/json" } });
	/** @type {unknown} */
	const data = await response.json();
	if (!isJsonRecord(data) || (!response.ok && response.status && response.status !== 404)) {
		throw new TypeError("Invalid userscript response");
	}
	return { ok: response.ok, data };
}

export async function wikiRoster() {
	const listing = await readJson("/v1/userscripts/wikis/");
	if (!listing.ok) throw new TypeError("Wiki roster unavailable");
	return readWikis(listing.data);
}

/** @param {{wiki:string,script:string}} state */
export async function scriptPage(state) {
	const response = await readJson(
		`/v1/userscripts/script/?wiki=${encodeURIComponent(state.wiki)}&title=${encodeURIComponent(state.script)}`
	);
	const coverage = readCoverage(response.data);
	const filedUnder = typeof response.data.filedUnder === "string" ? response.data.filedUnder : "";
	return { coverage, filedUnder, script: response.ok ? readScript(response.data) : null };
}

/** @param {{wiki:string,tier:string,owner:string,page:number}} state */
export async function directoryPage(state) {
	const offset = (state.page - 1) * USER_SCRIPT_PAGE_SIZE;
	const wikiParam = state.wiki ? `wiki=${encodeURIComponent(state.wiki)}&` : "";
	const response = await readJson(
		`/v1/userscripts/directory/?${wikiParam}tier=${encodeURIComponent(state.tier)}&owner=${encodeURIComponent(state.owner)}&limit=${USER_SCRIPT_PAGE_SIZE}&offset=${offset}`
	);
	return { coverage: readCoverage(response.data), listing: response.ok ? readDirectory(response.data) : null };
}

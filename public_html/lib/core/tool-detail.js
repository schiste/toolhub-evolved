// SPDX-License-Identifier: GPL-3.0-or-later
import { reportFailure } from "./failures.js";
import { apiGet, backendGetJson } from "./api.js";
import { serverWrite } from "./serversync.js";
import { isJsonArray, isJsonRecord } from "./json.js";

/** @param {string} name */
function detailPath(name) {
	return `/v1/tools/${encodeURIComponent(name)}/`;
}

/** @param {string} name @param {AbortSignal} [signal] */
export async function toolActionAudience(name, signal) {
	try {
		const context = await backendGetJson(`${detailPath(name)}viewer-context/`, signal);
		if (context?.audience === "verified_maintainer" || context?.audience === "tool_manager") {
			return context.audience;
		}
	} catch {
		if (!signal?.aborted) reportFailure("tool-viewer");
	}
	return "contributor";
}

/** @param {string} audience @param {boolean} writable @param {boolean} existing */
export function mayDeleteOfficialTool(audience, writable, existing) {
	return audience === "tool_manager" && writable && existing;
}

/** @param {string} name @param {AbortSignal} [signal] */
export async function toolPanels(name, signal) {
	const base = detailPath(name);
	const [signals, media] = await Promise.all([
		backendGetJson(`${base}signals/`, signal).catch(() => {
			if (!signal?.aborted) reportFailure("tool-signals");
			return null;
		}),
		backendGetJson(`${base}media/`, signal).catch(() => {
			if (!signal?.aborted) reportFailure("tool-media");
			return null;
		})
	]);
	return { signals, mediaRows: isJsonArray(media?.results) ? media.results.filter(isJsonRecord) : [] };
}

/** @param {string} name @param {boolean} enabled */
export function setToolThanks(name, enabled) {
	return serverWrite(enabled ? "POST" : "DELETE", `${detailPath(name)}thanks/`);
}

/** @param {string} name @param {{url:string,license:string,source:string}} media */
export function submitToolMedia(name, media) {
	return serverWrite("POST", `${detailPath(name)}media/`, media);
}

/** @param {string} name */
export function recordToolView(name) {
	return serverWrite("POST", `${detailPath(name)}events/`, { eventType: "view" });
}

/** @param {string} name */
export async function toolRevisions(name) {
	const data = await apiGet(`/tools/${encodeURIComponent(name)}/revisions/`, { page_size: "20" }).catch(() => {
		reportFailure("tool-revisions");
		return null;
	});
	if (!data) return null;
	return isJsonArray(data.results) ? data.results.filter(isJsonRecord) : [];
}

/** @param {string} name @param {string} fromId @param {string} toId */
export async function toolRevisionDiff(name, fromId, toId) {
	const from = encodeURIComponent(String(fromId));
	const to = encodeURIComponent(String(toId));
	const data = await apiGet(`/tools/${encodeURIComponent(name)}/revisions/${from}/diff/${to}/`).catch(() => {
		reportFailure("tool-diff");
		return null;
	});
	if (!data) return null;
	const operations = isJsonArray(data.operations) && data.operations.every(isJsonRecord) ? data.operations : null;
	return { operations, original: data.original, result: data.result };
}

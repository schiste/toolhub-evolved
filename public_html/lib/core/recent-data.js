// SPDX-License-Identifier: GPL-3.0-or-later
import { reportFailure } from "./failures.js";
import { isJsonRecord } from "./json.js";
import { apiGet, backendGetJson } from "./api.js";
import { publicActivityRows } from "./activity-privacy.js";

/** @param {string[]} batch @param {AbortSignal} [signal] */
export async function lookupRecentOwners(batch, signal) {
	const params = new URLSearchParams();
	for (const name of batch) params.append("tool", name);
	let data;
	try {
		data = await backendGetJson(`/v1/recent/owners/?${params.toString()}`, signal);
		if (!isJsonRecord(data?.owners)) throw new TypeError("Unavailable owner lookup");
	} catch {
		if (signal?.aborted) return [];
		reportFailure("recent-owners");
		return batch.map((name) => ({ name, owner: "", deferred: true }));
	}
	const owners = data.owners;
	const meta = isJsonRecord(data.meta) ? data.meta : {};
	return batch.map((name) => {
		const owner = Object.hasOwn(owners, name) ? String(owners[name] || "") : "";
		const source = meta[name];
		return { name, owner, deferred: isJsonRecord(source) && source.source === "deferred" };
	});
}

export async function recentChanges() {
	const data = await apiGet("/recent/", { page_size: "30" }).catch(() => {
		reportFailure("recent-changes", true);
		// A transport failure does not establish that the list replica is cold.
		return { results: [] };
	});
	return {
		changes: publicActivityRows(data.results),
		listActivityAvailable: !("listActivityAvailable" in data) || data.listActivityAvailable !== false
	};
}

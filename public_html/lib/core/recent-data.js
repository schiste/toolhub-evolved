// SPDX-License-Identifier: GPL-3.0-or-later
import { isJsonRecord } from "./json.js";
import { apiGet, backendGetJson } from "./api.js";
import { publicActivityRows } from "./activity-privacy.js";

/** @param {string[]} batch */
export async function lookupRecentOwners(batch) {
	const params = new URLSearchParams();
	for (const name of batch) params.append("tool", name);
	const data = await backendGetJson(`/v1/recent/owners/?${params.toString()}`).catch(() => null);
	const owners = isJsonRecord(data?.owners) ? data.owners : {};
	const meta = isJsonRecord(data?.meta) ? data.meta : {};
	return batch.map((name) => {
		const owner = Object.hasOwn(owners, name) ? String(owners[name] || "") : "";
		const source = meta[name];
		return { name, owner, deferred: isJsonRecord(source) && source.source === "deferred" };
	});
}

export async function recentChanges() {
	const data = await apiGet("/recent/", { page_size: "30" }).catch(() => ({ results: [] }));
	return {
		changes: publicActivityRows(data.results),
		listActivityAvailable: !("listActivityAvailable" in data) || data.listActivityAvailable !== false
	};
}

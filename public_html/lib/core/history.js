// SPDX-License-Identifier: GPL-3.0-or-later
import { reportFailure } from "./failures.js";
import { apiGet } from "./api.js";
import { isJsonRecord } from "./json.js";

export function recentAudit() {
	return apiGet("/auditlogs/", { page_size: "25" }).catch(() => {
		reportFailure("audit-history", true);
		return { results: [] };
	});
}

export async function recentCrawls() {
	const data = await apiGet("/crawler/runs/", { page_size: "12" });
	return Array.isArray(data.results) ? data.results.filter(isJsonRecord) : [];
}

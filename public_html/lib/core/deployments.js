// SPDX-License-Identifier: GPL-3.0-or-later
import { backendGetJson } from "./api.js";
import { isJsonRecord, isJsonArray } from "./json.js";

const deploymentsPath = "/data/deployments.json";
/** @typedef {{ id?: string, releaseId?: string, title?: string, sha?: string, releasedAt?: string, deployedAt?: string, marketing?: { technical?: string, user?: string } }} Deployment */

/** @param {unknown} item @returns {item is Deployment} */
function isDeployment(item) {
	if (!isJsonRecord(item)) return false;
	const marketing = item.marketing;
	return (
		[item.id, item.releaseId, item.title, item.sha, item.releasedAt, item.deployedAt].every(
			(value) => value === undefined || typeof value === "string"
		) &&
		(marketing === undefined ||
			(isJsonRecord(marketing) &&
				[marketing.user, marketing.technical].every(
					(value) => value === undefined || typeof value === "string"
				)))
	);
}

export async function readNotices() {
	const data = await backendGetJson(deploymentsPath);
	return data && isJsonArray(data.deployments)
		? { deployments: data.deployments.filter((item) => isDeployment(item)) }
		: null;
}

/** @param {AbortSignal} [signal] */
export async function readChangelog(signal) {
	const data = await backendGetJson(deploymentsPath, signal);
	return isJsonArray(data?.deployments)
		? data.deployments
				.filter((row) => isJsonRecord(row))
				.filter((row) => row.sha === null || row.sha === undefined || typeof row.sha === "string")
		: [];
}

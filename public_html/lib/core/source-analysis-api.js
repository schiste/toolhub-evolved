// SPDX-License-Identifier: GPL-3.0-or-later
import { backendGetJson } from "./api.js";
import { serverWrite } from "./serversync.js";

/** @typedef {{path:string, content:string}} SourceFile */

export function recentSourceReports() {
	return backendGetJson("/v1/source-analysis/?limit=5");
}

/** @param {{toolName:string, sourceLabel:string, files:SourceFile[],repositoryContext:Record<string,unknown>}} submission */
export function analyzeSource({ toolName, sourceLabel, files, repositoryContext }) {
	return serverWrite("POST", "/v1/source-analysis/", {
		toolName,
		sourceLabel,
		files,
		...(Object.keys(repositoryContext).length > 0 ? { repositoryContext } : {})
	});
}

/** @param {number} id @param {string} reviewStatus */
export function reviewSourceReport(id, reviewStatus) {
	return serverWrite("POST", `/v1/source-analysis/${encodeURIComponent(String(id))}/review/`, { reviewStatus });
}

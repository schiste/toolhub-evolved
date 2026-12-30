// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// Only invariant public reads may start before a view has parsed its URL or session.
const publicReads = {
	"/lists": "/v1/catalog/lists/?page_size=30",
	"/published-lists": "/v1/catalog/lists/?page_size=30",
	"/changelog": "/data/deployments.json",
	"/userscripts": "/v1/userscripts/wikis/",
	"/audit-logs": "/v1/catalog/auditlogs/?page_size=25",
	"/api-docs": "/v1/catalog/"
};

export function missingHints(hints) {
	return Object.entries(publicReads)
		.filter(([route, api]) => hints[route]?.api !== api || !hints[route]?.module)
		.map(([route]) => route);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const html = readFileSync("public_html/index.html", "utf8");
	const data = html.split('id="route-hints">')[1].split("</script>")[0];
	for (const route of missingHints(JSON.parse(data))) {
		console.error(`public_html/index.html: restore the public request hint for ${route}`);
		process.exitCode = 1;
	}
}

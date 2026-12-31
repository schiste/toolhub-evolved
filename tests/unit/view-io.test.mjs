// SPDX-License-Identifier: GPL-3.0-or-later
import { expect, it } from "vitest";
import { viewIoViolations } from "../../tools/check-view-io.mjs";

function check(name, body) {
	return viewIoViolations("views.js", `export async function ${name}() {\n${body}\n}`);
}

it.each(["composedHomeModel", "homeSectionsModel", "enrichHomeTools"])(
	"rejects consecutive summary waits in %s",
	(name) => {
		const featured = "attachEvolvedSummaries(featured)";
		const recent = "attachEvolvedSummaries(recentTools)";
		expect(check(name, `await Promise.all([endorsements(), ${featured}]);\nawait ${recent};`)).toEqual([
			expect.stringContaining("views.js:3 share one summary grace period")
		]);
		expect(check(name, `await Promise.all([await ${recent}, ${featured}]);`)).toHaveLength(1);
		expect(
			check(name, "await attachEvolvedSummaries(featuredRanked); await attachEvolvedSummaries(mostListedRanked);")
		).toHaveLength(1);
		expect(check(name, `await sections(); await Promise.all([${featured}, ${recent}]);`)).toEqual([]);
		expect(check(name, "await sections(); await attachEvolvedSummaries([...featured, ...recentTools]);")).toEqual(
			[]
		);
	}
);

it("allows endpoint reads to depend on the catalog client alone", () => {
	const client = 'import("../lib/core/explorer.js")';
	const ui = 'import("../lib/organisms/api-explorer.js")';
	expect(check("viewApiDocs", `await Promise.all([${client}, ${ui}]); await catalogEndpoints();`)).toHaveLength(1);
	expect(check("viewApiDocs", `await Promise.all([${client}.then(m => m.catalogEndpoints()), ${ui}]);`)).toEqual([]);
	expect(check("viewApiDocs", `await ${client}; await Promise.all([catalogEndpoints(), ${ui}]);`)).toEqual([]);
});

it("includes the members alias in the early stylesheet lookup", () => {
	const checkLookup = (key) => check("loadRouteModule", `const sheet = ROUTE_STYLES[${key}];`);
	expect(checkLookup("specifier")).toHaveLength(1);
	expect(checkLookup('specifier === "./members.js" ? "./other.js" : specifier')).toHaveLength(1);
	expect(checkLookup('specifier === "./members.js" ? "./authors.js" : specifier')).toEqual([]);
});

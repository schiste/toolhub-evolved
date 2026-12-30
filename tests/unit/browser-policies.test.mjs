// SPDX-License-Identifier: GPL-3.0-or-later
import { it, expect } from "vitest";
import { policyViolations } from "../../tools/check-browser-policies.mjs";

it.each([
	"new Intl.NumberFormat()",
	"new Intl.DateTimeFormat()",
	"Intl['Collator']()",
	"date.toLocaleDateString()",
	"date.toLocaleTimeString()",
	"value.toLocaleString()",
	"function positiveInteger(){}",
	"PAGE_SIZE_OPTIONS.includes(size)",
	"/mediawiki|wiktionary/.test(host)",
	'url.protocol === "http:"',
	"FIELD_LABELS[key]",
	"function save(){ if (version !== demoListGet(id)) return res; }",
	"deleteOfficialTool(name)"
])("detects duplicated policy: %s", (source) => {
	expect(policyViolations("views/test.js", source)).toHaveLength(1);
});

it("allows delegation and ignores comments", () => {
	expect(
		policyViolations(
			"views/test.js",
			"/* PAGE_SIZE_OPTIONS.includes(1) */ if(mayDeleteOfficialTool(ctx)) deleteOfficialTool(name)"
		)
	).toEqual([]);
	expect(policyViolations("lib/core/paging.js", "function positiveInteger(){}")).toEqual([]);
});

it("keeps presentation in formatters without restricting locale metadata or plural rules", () => {
	expect(policyViolations("lib/core/formatters.js", "new Intl.RelativeTimeFormat()")).toEqual([]);
	expect(
		policyViolations("lib/core/i18n.js", "Intl.getCanonicalLocales(tag); new Intl.PluralRules(locale);")
	).toEqual([]);
});

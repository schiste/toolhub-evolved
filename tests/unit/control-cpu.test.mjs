// SPDX-License-Identifier: GPL-3.0-or-later
import { expect, it } from "vitest";
import { controlCpuViolations } from "../../tools/check-control-cpu.mjs";

function check(name, body) {
	return controlCpuViolations("controls.js", `export function ${name}() {\n${body}\n}`);
}

it("rejects opposing list scans but allows string includes and indexed membership", () => {
	const scan = "after.filter(item => !before.includes(item));";
	expect(check("fieldChange", scan)).toEqual(["controls.js:2 index the opposite list before filtering"]);
	expect(check("fieldChange", 'before.filter(item => !after["includes"](item));')).toHaveLength(1);
	expect(
		check("fieldChange", 'const old = new Set(before); after.filter(item => item.includes("a") && !old.has(item));')
	).toEqual([]);
	expect(check("fieldChange", `// ${scan}\n"${scan}"`)).toEqual([]);
});

it("keeps keyboard selection separate from query updates", () => {
	for (const body of ["render();", "commandItems(query);", "list.replaceChildren(...options);"]) {
		expect(check("setActiveIndex", body)).toHaveLength(1);
		expect(check("openCommandPalette", body)).toEqual([]);
	}
	expect(check("setActiveIndex", 'option.setAttribute("aria-selected", "true");')).toEqual([]);
});

it("rejects repeated identity scans but permits single lookups and indexes built before a loop", () => {
	expect(check("authorByline", "names.map(name => personForRelationshipLabel(people, name, role));")).toHaveLength(1);
	expect(check("authorLink", "(tool.authorObjs || []).find(match);")).toHaveLength(1);
	expect(check("bylines", "const lookup = relationshipLabelLookup(people, role); names.map(lookup);")).toEqual([]);
	expect(check("single", "tool.authorObjs.find(match);")).toEqual([]);
});

it("distinguishes per-input work from form setup", () => {
	expect(check("collect", "initialRecord(entry, identity);")).toHaveLength(1);
	expect(check("mountForm", "const refresh = () => form.querySelector(selector);")).toHaveLength(1);
	expect(
		check("mountForm", "const defaults = initialRecord(entry, identity); form.querySelector(selector);")
	).toEqual([]);
});

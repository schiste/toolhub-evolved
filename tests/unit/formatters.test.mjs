// SPDX-License-Identifier: GPL-3.0-or-later
import { expect, it } from "vitest";
import { createFormatters } from "../../public_html/lib/core/formatters.js";

it("keeps numbers, dates and titles in the requested app locale", () => {
	const german = createFormatters("de");
	expect(german.number.format(1234.5)).toBe("1.234,5");
	expect(german.edition.format(new Date("2026-04-02T23:59:59Z"))).toBe("2. April 2026");
	expect(german.titles.compare("Tool 2", "tool 10")).toBeLessThan(0);
	for (const formatter of Object.values(german)) {
		expect(formatter.resolvedOptions().locale).toMatch(/^de/);
	}
});

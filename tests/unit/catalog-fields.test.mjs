// SPDX-License-Identifier: GPL-3.0-or-later
import { it, expect } from "vitest";
import { catalogFieldLabel } from "../../public_html/lib/core/catalog-fields.js";

it("resolves only own catalog translations", () => {
	const labels = { wiki_url: () => "Wiki URL" };
	expect(catalogFieldLabel(labels, "wiki_url")).toBe("Wiki URL");
	expect(catalogFieldLabel(labels, "new-field_name")).toBe("New field name");
	expect(catalogFieldLabel(labels, "constructor")).toBe("Constructor");
	expect(catalogFieldLabel(labels, "__proto__")).toBe(" proto ");
});

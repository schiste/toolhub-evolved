// SPDX-License-Identifier: GPL-3.0-or-later
import { expect, test } from "vitest";
import { INDEX, normalizeTool } from "../../public_html/lib/core/tool-normalizer.js";
import { clearApiCache } from "../../public_html/lib/core/api.js";

test("the normalized index evicts oldest insertions and honors replacement and reset", () => {
	clearApiCache();
	expect(Object.getPrototypeOf(INDEX)).toBeNull();
	for (let i = 512; i > 0; i--) normalizeTool({ name: String(i), title: String(i) });
	normalizeTool({ name: "512", title: "new" });
	normalizeTool({ name: "__proto__" });
	expect(INDEX["512"].title).toBe("new");
	expect(INDEX["511"]).toBeUndefined();
	expect(Object.hasOwn(INDEX, "__proto__")).toBe(true);
	expect(Object.keys(INDEX)).toHaveLength(512);
	clearApiCache();
	expect(Object.keys(INDEX)).toHaveLength(0);
});

// SPDX-License-Identifier: GPL-3.0-or-later
import { it, expect } from "vitest";
import { concurrencyViolations } from "../../tools/check-browser-concurrency.mjs";

it("requires exclusive mutations and current request ownership", () => {
	expect(
		concurrencyViolations(
			"api.js",
			`
    actionHandler("tool-retry", submit);
    form.addEventListener("submit",async()=>save());
    useEffect(async()=>{ await load(); setState(1); });
    apiInflight.delete(url);`
		)
	).toHaveLength(4);
	expect(
		concurrencyViolations(
			"api.js",
			`
    exclusiveAction("tool-retry",submit,tool);
    actionHandler("list-search",run);
    if(apiInflight.get(url)===request) apiInflight.delete(url);`
		)
	).toEqual([]);
});

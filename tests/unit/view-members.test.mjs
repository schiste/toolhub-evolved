// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { render } from "../../public_html/views/router.js";
import { viewPeople } from "../../public_html/views/authors.js";

vi.mock("../../public_html/views/authors.js", () => ({ viewPeople: vi.fn() }));

test("members starts the people stylesheet during dispatch and only mounts the current visit after load", async () => {
	document.body.innerHTML = '<main id="view"></main>';
	// Hold the stylesheet offline until both visits have requested it.
	const append = vi.spyOn(document.head, "append").mockImplementation(() => {});
	const first = Promise.withResolvers();
	const second = Promise.withResolvers();
	viewPeople.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
	const mount = vi.fn();
	const page = { title: "People", html: "<h1>People</h1>", mount, styles: ["/styles/authors.css"] };
	try {
		history.replaceState({}, "", "/members?view=legacy&q=first");
		const stale = render();
		await vi.waitFor(() => assert.equal(viewPeople.mock.calls.length, 1));
		const [signal] = viewPeople.mock.calls[0];
		assert.equal(append.mock.calls.length, 1);
		const [sheet] = append.mock.calls[0];
		assert.equal(sheet.getAttribute("href"), "/styles/authors.css");

		history.replaceState({}, "", "/members?view=legacy&q=next");
		const current = render();
		assert.ok(signal.aborted);
		first.resolve(page);
		await stale;
		second.resolve(page);
		await vi.dynamicImportSettled();
		assert.equal(append.mock.calls.length, 1);
		assert.equal(mount.mock.calls.length, 0);
		assert.equal(location.pathname, "/members");
		sheet.dispatchEvent(new Event("load"));
		await current;
		assert.equal(mount.mock.calls.length, 1);
		assert.equal(location.pathname + location.search, "/people?q=next");
		assert.equal(document.title, "People");
	} finally {
		append.mockRestore();
	}
});

test("a failed stylesheet can be loaded on the next visit", async () => {
	document.body.innerHTML = '<main id="view"></main>';
	const append = vi.spyOn(document.head, "append").mockImplementation(() => {});
	viewPeople.mockResolvedValue({ title: "People", html: "People", styles: ["/styles/authors.css"] });
	try {
		for (const outcome of ["error", "load"]) {
			history.replaceState({}, "", "/members");
			const visit = render();
			await vi.waitFor(() => assert.equal(append.mock.calls.length, outcome === "error" ? 1 : 2));
			await vi.dynamicImportSettled();
			append.mock.calls.at(-1)[0].dispatchEvent(new Event(outcome));
			await visit;
		}
	} finally {
		append.mockRestore();
	}
});

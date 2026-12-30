// SPDX-License-Identifier: GPL-3.0-or-later
//
// index.html starts a route's main read before app.js has parsed, which only
// helps while the url it guesses is the url the view goes on to request. A hint
// that stops matching does not break the page — it silently stops helping, and
// a page that is merely slower again is not something anyone reports. So rather
// than assert on the shape of the table, these tests drive the real
// path → dispatch → view → fetch chain and compare what actually goes out.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { missingHints } from "../../tools/check-route-io.mjs";
import { routeHints, shellScript } from "./route-shell.mjs";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, test, vi } from "vitest";
import { apiGet, clearApiCache, READ_TIMEOUT_MS } from "../../public_html/lib/core/api.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const realFetch = globalThis.fetch;

/** Every url the app asks for while rendering `path`, in order. */
async function urlsRequestedBy(routePath) {
	const asked = [];
	globalThis.fetch = (input) => {
		asked.push(String(input));
		// Enough of a Response for the read paths; the views are free to fail
		// past this point, since only the request is under test.
		return Promise.resolve(
			new Response(JSON.stringify({ results: [], workers: [], counts: {} }), {
				status: 200,
				headers: { "Content-Type": "application/json" }
			})
		);
	};
	const { dispatch } = await import("../../public_html/views/router.js");
	globalThis.history.replaceState(null, "", routePath);

	const view = await dispatch();
	document.body.innerHTML = `<div id="view">${view.html || ""}</div>`;
	if (typeof view.mount === "function") view.mount();
	// Let the mount's reads reach the stub.
	await new Promise((resolve) => setTimeout(resolve, 0));
	return asked;
}

beforeEach(() => {
	localStorage.clear();
	sessionStorage.clear();
});

afterEach(() => {
	globalThis.fetch = realFetch;
});

test("every hinted route asks for exactly the url the shell started", async () => {
	const hints = routeHints();
	assert.ok(Object.keys(hints).length > 0, "the hint table is empty, so no route gets a head start");

	for (const [routePath, hint] of Object.entries(hints)) {
		clearApiCache();
		const asked = await urlsRequestedBy(routePath);
		assert.ok(
			asked.some((url) => url === hint.api || url.endsWith(hint.api)),
			`${routePath} hints ${hint.api}, but rendering it requested ${JSON.stringify(asked)}. ` +
				`Update the route-hints table in public_html/index.html to match.`
		);
	}
});

test("every hinted route names a view module that exists", () => {
	for (const [routePath, hint] of Object.entries(routeHints())) {
		// The build resolves this to bundle urls and fails loudly if it cannot,
		// but the build only runs on deploy; catch a bad rename here instead.
		assert.ok(hint.module, `${routePath} has no module to preload`);
		assert.ok(
			fs.existsSync(path.join(ROOT, "public_html", hint.module)),
			`${routePath} preloads ${hint.module}, which does not exist`
		);
	}
});

// Exercise the shipped inline script before the module claims its response.
function startShellRead(fetcher, pathname = "/recent") {
	const selector = "script:not([src]):not([type])";
	const shell = { addEventListener: vi.fn() };
	runInNewContext(shellScript(selector), {
		window: shell,
		location: { pathname },
		document: {
			getElementById: () => ({ textContent: JSON.stringify(routeHints()) }),
			createElement: () => ({}),
			head: { appendChild: vi.fn() }
		},
		setTimeout,
		fetch: fetcher,
		AbortController
	});
	vi.stubGlobal("__preflight", shell.__preflight);
	return shell.__preflight;
}

for (const cause of ["expiry", "clear", "fresh cache"]) {
	test(`unused shell requests release on ${cause} and cannot satisfy a later read`, async () => {
		vi.useFakeTimers();
		clearApiCache();
		const hint = routeHints()["/recent"].api;
		const pending = Promise.withResolvers();
		const shellFetch = vi.fn(() => pending.promise);
		const read = () => apiGet("/recent/", { page_size: "30" });
		try {
			const started = startShellRead(shellFetch);
			assert.ok(started.has(hint));
			globalThis.fetch = vi.fn(async () => Response.json({ version: "new" }));
			if (cause === "expiry") {
				await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS);
			} else if (cause === "fresh cache") {
				localStorage.setItem(
					"toolhub-api-cache:v1",
					JSON.stringify({ entries: [[hint, { data: { version: "cached" }, ts: Date.now() }]] })
				);
				assert.deepEqual(await read(), { version: "cached" });
			} else {
				clearApiCache();
			}
			assert.equal(started.size, 0);
			assert.ok(shellFetch.mock.calls[0][1].signal.aborted);
			pending.reject(new Error("abandoned"));
			clearApiCache();
			assert.deepEqual(await read(), { version: "new" });
			assert.equal(fetch.mock.calls.length, 1);
		} finally {
			clearApiCache();
			vi.unstubAllGlobals();
			vi.useRealTimers();
		}
	});
}

test("claiming a shell request retires its expiry and transfers the controller to the read", async () => {
	vi.useFakeTimers();
	clearApiCache();
	const shellFetch = vi.fn(() => new Promise(() => {}));
	try {
		const started = startShellRead(shellFetch);
		await vi.advanceTimersByTimeAsync(1000);
		const rejection = assert.rejects(apiGet("/recent/", { page_size: "30" }), { name: "TimeoutError" });
		assert.equal(started.size, 0);
		const signal = shellFetch.mock.calls[0][1].signal;
		await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS - 1);
		assert.equal(signal.aborted, false);
		await vi.advanceTimersByTimeAsync(1);
		await rejection;
		assert.ok(signal.aborted);
	} finally {
		clearApiCache();
		vi.unstubAllGlobals();
		vi.useRealTimers();
	}
});

test("shell script selection respects tag case and excludes external code", () => {
	assert.equal(
		shellScript(
			"script:not([src]):not([type])",
			'<SCRIPT src="a.js"></SCRIPT><ScRiPt nonce="abc">example()</SCRIPT>'
		),
		"example()"
	);
});

test("fixed public hints start before dispatch and are claimed once across aliases", async () => {
	const hints = routeHints();
	assert.deepEqual(missingHints(hints), []);
	assert.deepEqual(missingHints({ ...hints, "/lists": { api: "/wrong" } }), ["/lists"]);
	for (const route of missingHints({})) {
		clearApiCache();
		const url = hints[route].api;
		const start = vi.fn(async () => Response.json({ results: [], deployments: [], wikis: [] }));
		try {
			const pending = startShellRead(start, route);
			assert.ok(pending.has(url), route);
			assert.equal(start.mock.calls.length, 1);
			const asked = await urlsRequestedBy(route);
			assert.equal(pending.size, 0, route);
			assert.ok(!asked.includes(url), route);
		} finally {
			clearApiCache();
			vi.unstubAllGlobals();
		}
	}
});

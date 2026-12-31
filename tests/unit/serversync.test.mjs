// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";

// Each test gets a fresh module graph: serversync/session/store hold module
// state (session snapshot, the push chain, the registered hook).
async function load() {
	vi.resetModules();
	const serversync = await import("../../public_html/lib/core/serversync.js");
	const store = await import("../../public_html/lib/core/store.js");
	const session = await import("../../public_html/lib/core/session.js");
	const api = await import("../../public_html/lib/core/api.js");
	session.setAuthRender(() => {});
	return { api, serversync, store, session };
}

/** Install a fetch stub routing by URL; records every call. */
function mockFetch(routes) {
	const calls = [];
	globalThis.fetch = vi.fn(async (url, opts = {}) => {
		calls.push({ url, opts });
		const route = routes[url];
		if (!route) throw new TypeError(`network down: ${url}`);
		if (route.reject) throw new TypeError("network down");
		return { ok: route.ok !== false, status: route.status, json: async () => route.json };
	});
	return calls;
}

async function flush() {
	// settle the serialized push chain (two awaits per link)
	await Promise.resolve();
	await Promise.resolve();
	await Promise.resolve();
}

beforeEach(() => {
	localStorage.clear();
});

test("backend unreachable → demo mode, no server user", async () => {
	const { serversync, session } = await load();
	mockFetch({}); // every fetch throws
	assert.equal(await serversync.initServerSync(), false);
	assert.equal(serversync.oauthAvailable(), false);
	assert.equal(serversync.devLoginAvailable(), false);
	assert.equal(serversync.officialWriteAvailable(), false);
	assert.equal(session.serverUserName(), null);
});

test("logged out: learns oauth availability from /v1/config/", async () => {
	const { serversync, session } = await load();
	let rendered = 0;
	session.setAuthRender(() => {
		rendered += 1;
	});
	mockFetch({
		"/v1/user/": { ok: false, json: {} },
		"/v1/config/": { json: { oauth: true, devLogin: true } }
	});
	assert.equal(await serversync.initServerSync(), false);
	assert.equal(serversync.oauthAvailable(), true);
	assert.equal(serversync.devLoginAvailable(), true);
	assert.equal(serversync.officialWriteAvailable(), false);
	assert.equal(session.serverUserName(), null);
	assert.equal(rendered, 2); // auth resolves before optional sign-in capabilities, then the account UI upgrades
});

test("logged out with config unavailable → oauth treated as unconfigured", async () => {
	const { serversync } = await load();
	mockFetch({ "/v1/user/": { json: { authenticated: false } } }); // /v1/config/ throws
	assert.equal(await serversync.initServerSync(), false);
	assert.equal(serversync.oauthAvailable(), false);
	assert.equal(serversync.devLoginAvailable(), false);
	assert.equal(serversync.officialWriteAvailable(), false);
});

test("authenticated but overlay pull fails → still shows the real session", async () => {
	const warn = vi.fn();
	window.addEventListener("toolhub:operation-failed", warn, { once: true });
	const { serversync, session } = await load();
	mockFetch({ "/v1/user/": { json: { authenticated: true, username: "Ada", csrf: "c" } } });
	assert.equal(await serversync.initServerSync(), true);
	assert.deepEqual(warn.mock.calls[0][0].detail, { operation: "overlay-read", visible: true });
	assert.equal(session.serverUserName(), "Ada");
	assert.equal(serversync.oauthAvailable(), true);
	assert.equal(serversync.officialWriteAvailable(), true);
});

test("authenticated local dev session disables official Toolhub writes", async () => {
	const { serversync, session } = await load();
	mockFetch({ "/v1/user/": { json: { authenticated: true, username: "Dev", csrf: "c", officialWrites: false } } });
	assert.equal(await serversync.initServerSync(), true);
	assert.equal(session.serverUserName(), "Dev");
	assert.equal(serversync.oauthAvailable(), true);
	assert.equal(serversync.devLoginAvailable(), false);
	assert.equal(serversync.officialWriteAvailable(), false);
	assert.throws(() => serversync.officialWrite("POST", "/v1/write/tools/", { name: "x" }), /OAuth grant/);
});

test("authenticated: pulls the overlay, activates identity + write-through", async () => {
	const { serversync, store, session } = await load();
	const calls = mockFetch({
		"/v1/user/": { json: { authenticated: true, username: "Grace Hopper", csrf: "tok-1" } },
		"/v1/overlay/": {
			json: { favorites: ["alpha"], lists: [], toolEdits: { t: { title: "X" } } } // partial: other keys untouched
		},
		"/v1/overlay/favorites": { json: { ok: true } }
	});
	assert.equal(await serversync.initServerSync(), true);
	// pulled server copy landed in the localStorage cache
	assert.deepEqual(store.favNames(), ["alpha"]);
	assert.deepEqual(store.toolEditsMap(), { t: { title: "X" } });
	// real identity active: username + feature mode on
	assert.equal(session.serverUserName(), "Grace Hopper");
	assert.equal(session.USER.name, "Grace Hopper");
	assert.equal(session.expOn(), true);
	assert.equal(serversync.oauthAvailable(), true);
	// the pull itself must NOT have pushed anything back
	assert.equal(calls.filter((c) => c.opts.method === "PUT").length, 0);
	// a mutation now writes through with the CSRF token
	store.toggleFav("beta");
	await flush();
	const put = calls.find((c) => c.opts.method === "PUT");
	assert.ok(put);
	assert.equal(put.url, "/v1/overlay/favorites");
	assert.equal(put.opts.headers["X-CSRF-Token"], "tok-1");
	assert.deepEqual(JSON.parse(put.opts.body), ["alpha", "beta"]);
	// cleanup: restore module-independent globals
	session.setServerUser(null);
	session.USER.name = "Ada Lovelace";
	session.applyExp(false);
});

test("officialWrite uses the authenticated session CSRF token", async () => {
	const { api, serversync, session } = await load();
	const calls = mockFetch({
		"/v1/user/": { json: { authenticated: true, username: "Ada", csrf: "tok-official" } },
		"/v1/overlay/": { json: {} },
		"/v1/catalog/tools/x/": { json: { name: "x", title: "cached" } },
		"/v1/toolhub/tools/": { json: { ok: true, toolhub: { name: "x" } } }
	});
	const cached = await api.apiGet("/tools/x/");
	assert.equal(await api.apiGet("/tools/x/"), cached);
	assert.equal(serversync.officialWriteAvailable(), false);
	assert.equal(await serversync.initServerSync(), true);
	assert.equal(serversync.officialWriteAvailable(), true);
	const data = await serversync.officialWrite("POST", "/v1/toolhub/tools/", { name: "x" });
	assert.deepEqual(data, { ok: true, toolhub: { name: "x" } });
	await api.apiGet("/tools/x/");
	const call = calls.find((c) => c.url === "/v1/toolhub/tools/");
	assert.equal(call.opts.method, "POST");
	assert.equal(call.opts.headers["X-CSRF-Token"], "tok-official");
	assert.deepEqual(JSON.parse(call.opts.body), { name: "x" });
	assert.equal(calls.filter((c) => c.url === "/v1/catalog/tools/x/").length, 2);
	session.setServerUser(null);
	session.USER.name = "Ada Lovelace";
	session.applyExp(false);
});

test("officialWrite rejects before a Toolhub session is established", async () => {
	const { serversync } = await load();
	assert.equal(serversync.officialWriteAvailable(), false);
	assert.throws(() => serversync.officialWrite("POST", "/v1/toolhub/tools/", { name: "x" }), /sign-in is required/);
});

test("a failed overlay push does not strand later pushes", async () => {
	const { serversync, store, session } = await load();
	const calls = mockFetch({
		"/v1/user/": { json: { authenticated: true, username: "Ada", csrf: "token" } },
		"/v1/overlay/": { json: { favorites: [] } }
	});
	assert.equal(await serversync.initServerSync(), true);
	store.toggleFav("one"); // PUT /v1/overlay/favorites is unrouted → rejects
	await flush();
	store.toggleFav("two");
	await vi.waitFor(() => assert.equal(calls.filter((c) => c.opts.method === "PUT").length, 2));
	const puts = calls.filter((c) => c.opts.method === "PUT");
	assert.equal(puts.length, 2); // the chain survived the first failure
	assert.equal(puts[0].opts.headers["X-CSRF-Token"], "token");
	session.setServerUser(null);
	session.USER.name = "Ada Lovelace";
	session.applyExp(false);
});

test("string flags never grant a session or enable sign-in capabilities", async () => {
	const { serversync, session } = await load();
	const calls = mockFetch({
		"/v1/user/": { json: { authenticated: "false", csrf: "unexpected", username: "Ada" } },
		"/v1/config/": { json: { oauth: "false", devLogin: 1 } }
	});
	assert.equal(await serversync.initServerSync(), false);
	assert.equal(session.serverUserName(), null);
	assert.equal(serversync.csrfToken(), "");
	assert.equal(serversync.officialWriteAvailable(), false);
	assert.equal(serversync.oauthAvailable(), false);
	assert.equal(serversync.devLoginAvailable(), false);
	assert.equal(
		calls.some(({ url }) => url === "/v1/overlay/"),
		false
	);
});

test("incompatible session fields do not become strings or official grants", async () => {
	const { serversync, session } = await load();
	for (const invalid of [{ username: {} }, { csrf: ["token"] }]) {
		mockFetch({ "/v1/user/": { json: { authenticated: true, username: "Ada", csrf: "token", ...invalid } } });
		assert.equal(await serversync.initServerSync(), false);
		assert.equal(serversync.csrfToken(), "");
	}
	mockFetch({
		"/v1/user/": { json: { authenticated: true, username: "Ada", csrf: "token", officialWrites: "false" } }
	});
	assert.equal(await serversync.initServerSync(), true);
	assert.equal(session.serverUserName(), "Ada");
	assert.equal(serversync.officialWriteAvailable(), false);
	assert.equal(serversync.csrfToken(), "token");
});

test("overlay hydration validates each collection before storing or replacing it", async () => {
	const { serversync, store } = await load();
	const user = { authenticated: true, username: "Ada", csrf: "token" };
	const valid = {
		favorites: ["one"],
		lists: [{ id: "list", title: "Test", tools: ["one"] }],
		toolEdits: { one: { title: "Example" } },
		toolAnnos: { one: { license: "cc0" } },
		toolNew: { one: { title: "New" } },
		crawlerUrls: [{ url: "https://example.org/data" }],
		revisions: [{ id: 1 }],
		auditlogs: [{ id: 3 }]
	};
	mockFetch({ "/v1/user/": { json: user }, "/v1/overlay/": { json: valid } });
	assert.equal(await serversync.initServerSync(), true);
	for (const [key, value] of Object.entries(valid)) assert.deepEqual(store.demoStore.get(key), value);
	const invalid = {
		favorites: ["one", false],
		lists: [{ id: "list", title: "Test", tools: [null] }],
		toolEdits: { one: null },
		toolAnnos: [],
		toolNew: { one: "broken" },
		crawlerUrls: [{ url: 1 }],
		revisions: [false],
		auditlogs: [null]
	};
	const calls = mockFetch({
		"/v1/user/": { json: user },
		"/v1/overlay/": { json: { ...invalid, toolAnnos: { one: { title: "Kept" } } } }
	});
	assert.equal(await serversync.initServerSync(), true);
	for (const [key, value] of Object.entries(valid)) {
		if (key === "toolAnnos") continue;
		assert.deepEqual(store.demoStore.get(key), value);
	}
	assert.deepEqual(store.toolAnnosMap(), { one: { title: "Kept" } });
	store.toggleFav("two");
	await flush();
	assert.equal(
		calls.some(({ opts }) => opts.method === "PUT"),
		false
	);
});

test("losing a valid session detaches earlier overlay write-through", async () => {
	const { serversync, store } = await load();
	mockFetch({
		"/v1/user/": { json: { authenticated: true, username: "Ada", csrf: "token" } },
		"/v1/overlay/": { json: {} }
	});
	await serversync.initServerSync();
	const calls = mockFetch({ "/v1/user/": { json: { authenticated: false } } });
	await serversync.initServerSync();
	store.demoStore.set("favorites", []);
	await flush();
	assert.equal(
		calls.some(({ opts }) => opts.method === "PUT"),
		false
	);
});

test("write replies preserve empty responses and reject malformed fields", async () => {
	const { serversync } = await load();
	mockFetch({
		"/v1/user/": { json: { authenticated: true, username: "Ada", csrf: "token" } },
		"/v1/write/lists/": { json: { local: { title: 4 } } },
		"/v1/tools/test/": { json: null },
		"/v1/issue-reports/": { json: { url: 3, number: 4 } },
		"/v1/me/account-links/toolforge/challenges/": { json: { challengeId: "abc", challenge: 42 } },
		"/v1/toolinfo/signing-payload/": { json: { canonicalPayload: [] } }
	});
	await serversync.initServerSync();
	assert.equal(await serversync.serverWrite("DELETE", "/v1/tools/test/"), null);
	for (const path of [
		"/v1/write/lists/",
		"/v1/issue-reports/",
		"/v1/me/account-links/toolforge/challenges/",
		"/v1/toolinfo/signing-payload/"
	]) {
		await assert.rejects(serversync.serverWrite("POST", path), /invalid.*response/i);
	}
});

test("server write responses retain their endpoint-specific fields", async () => {
	const { serversync } = await load();
	const replies = {
		"/v1/issue-reports/": { url: "https://github.com/example/issues/42", number: 42 },
		"/v1/me/account-links/toolforge/challenges/": { challengeId: "abc", challenge: "proof" },
		"/v1/toolinfo/ownership-challenges/": { challenge: { id: 3, token: "opaque" } },
		"/v1/toolinfo/signing-payload/": {
			canonicalPayload: "{}",
			canonicalPayloadBase64: "e30=",
			signatureMetadata: {},
			signedToolinfoPreview: {}
		},
		"/v1/write/lists/": { local: { title: "Example", tools: ["one"], officialId: 5 }, toolhub: { id: 5 } }
	};
	mockFetch({
		"/v1/user/": { json: { authenticated: true, username: "Ada", csrf: "token" } },
		...Object.fromEntries(Object.entries(replies).map(([path, json]) => [path, { json }]))
	});
	await serversync.initServerSync();
	for (const [path, reply] of Object.entries(replies)) {
		assert.deepEqual(await serversync.serverWrite("POST", path), reply);
	}
});

test("lifecycle metadata preserves valid nested statuses and false ownership", async () => {
	const { serversync } = await load();
	assert.deepEqual(
		serversync.lifecycleMeta(
			{ local: { viewerOwned: false, visibility: "public", toolhubResponse: { status: 403, code: "denied" } } },
			["visibility"]
		),
		{
			source: "local",
			syncStatus: "local_fallback",
			viewerOwned: false,
			visibility: "public",
			toolhubResponse: { status: 403, code: "denied" },
			toolhubStatus: 403,
			toolhubCode: "denied"
		}
	);
	assert.deepEqual(
		serversync.lifecycleMeta({
			local: { viewerOwned: "false", officialId: "12", toolhubResponse: [1], lastError: 32 }
		}),
		{ source: "local", syncStatus: "local_fallback" }
	);
});

test("overlay hydration preserves legacy lists and rejects malformed row metadata", async () => {
	const { serversync, store } = await load();
	const user = { authenticated: true, username: "Ada", csrf: "token" };
	const lists = [
		{ id: 5, title: "Five" },
		{ id: "six", tools: ["demo"] }
	];
	const crawlerUrls = [{ url: "https://example.org/kept", id: 2 }];
	mockFetch({ "/v1/user/": { json: user }, "/v1/overlay/": { json: { lists, crawlerUrls } } });
	assert.equal(await serversync.initServerSync(), true);
	assert.deepEqual(store.demoLists(), lists);
	const invalid = {
		lists: [{ id: "bad", title: "Example", tools: [], viewerOwned: "false" }],
		crawlerUrls: [{ url: "https://example.org/bad", id: "oops" }]
	};
	mockFetch({ "/v1/user/": { json: user }, "/v1/overlay/": { json: invalid } });
	assert.equal(await serversync.initServerSync(), true);
	assert.deepEqual(store.demoStore.get("lists"), lists);
	assert.deepEqual(store.demoStore.get("crawlerUrls"), crawlerUrls);
});

test("hydration grants are available before identity, and a stale overlay cannot replace another account", async () => {
	const { serversync, session, store } = await load();
	const { promise, resolve } = Promise.withResolvers();
	const calls = mockFetch({
		"/v1/user/": { json: { authenticated: true, username: "Ada", csrf: "a" } },
		"/v1/overlay/": { json: promise }
	});
	const pending = serversync.initServerSync();
	await vi.waitFor(() => assert.ok(calls.some((c) => c.url === "/v1/overlay/")));
	assert.equal(session.serverSessionResolved(), false);
	assert.equal(session.signedIn(), false);
	assert.equal(session.serverUserName(), null);
	assert.equal(serversync.csrfToken(), "a");
	assert.equal(serversync.officialWriteAvailable(), true);
	mockFetch({
		"/v1/user/": { json: { authenticated: true, username: "Grace", csrf: "b", officialWrites: false } },
		"/v1/overlay/": { json: { favorites: ["new"] } }
	});
	const fresh = serversync.initServerSync();
	assert.equal(serversync.csrfToken(), "");
	assert.equal(await fresh, true);
	resolve({ favorites: ["old"] });
	assert.equal(await pending, false);
	assert.equal(session.serverUserName(), "Grace");
	assert.equal(serversync.csrfToken(), "b");
	assert.equal(serversync.officialWriteAvailable(), false);
	assert.deepEqual(store.favNames(), ["new"]);
});

test("guest resolves before configuration and late capabilities cannot undo a new session", async () => {
	const { serversync, session } = await load();
	const { promise, resolve } = Promise.withResolvers();
	const calls = mockFetch({ "/v1/user/": { json: {} }, "/v1/config/": { json: promise } });
	const pending = serversync.initServerSync();
	await vi.waitFor(() => assert.ok(calls.some((c) => c.url === "/v1/config/")));
	assert.equal(session.serverSessionResolved(), true);
	assert.equal(session.signedIn(), false);
	mockFetch({ "/v1/user/": { json: { authenticated: true, username: "Ada", csrf: "a" } } });
	assert.equal(await serversync.initServerSync(), true);
	resolve({ devLogin: true });
	assert.equal(await pending, false);
	assert.equal(session.serverUserName(), "Ada");
	assert.equal(serversync.devLoginAvailable(), false);
	assert.equal(serversync.oauthAvailable(), true);
});

test("sign-out revokes grants and stops queued and subsequent overlay writes", async () => {
	const { serversync, session, store } = await load();
	const calls = mockFetch({
		"/v1/user/": { json: { authenticated: true, username: "Ada", csrf: "a" } },
		"/v1/overlay/": { json: { favorites: [] } }
	});
	await serversync.initServerSync();
	store.toggleFav("queued");
	session.setServerUser(null);
	assert.equal(serversync.csrfToken(), "");
	assert.equal(serversync.officialWriteAvailable(), false);
	assert.throws(() => serversync.serverWrite("POST", "/"), /sign-in/);
	assert.throws(() => serversync.officialWrite("POST", "/"), /sign-in/);
	store.toggleFav("later");
	await flush();
	assert.equal(
		calls.some((c) => c.opts.method === "PUT"),
		false
	);
});

test.each([true, false])(
	"a stale user response (authenticated=%s) cannot issue new requests after sign-out",
	async (authenticated) => {
		const { serversync, session } = await load();
		const { promise, resolve } = Promise.withResolvers();
		const calls = mockFetch({ "/v1/user/": { json: promise } });
		const pending = serversync.initServerSync();
		session.setServerUser(null);
		resolve({ authenticated, username: "Ada", csrf: "a" });
		assert.equal(await pending, false);
		assert.equal(session.signedIn(), false);
		assert.equal(calls.length, 1);
	}
);

test("rapid favorites serialize with overlay writes and snapshot the submitted fields", async () => {
	const { serversync, store } = await load();
	mockFetch({
		"/v1/user/": { json: { authenticated: true, username: "Ada", csrf: "token" } },
		"/v1/overlay/": { json: { favorites: [] } }
	});
	await serversync.initServerSync();
	const gate = Promise.withResolvers();
	const seen = [];
	globalThis.fetch = vi.fn(async (url, opts) => {
		seen.push([opts.method, url, opts.body]);
		if (seen.length === 1) await gate.promise;
		return { ok: true, status: 204 };
	});
	store.toggleFav("one");
	const payload = { name: "one" };
	const path = "/v1/write/user/favorites/";
	const first = serversync.officialWrite("POST", path, payload);
	payload.name = "changed";
	store.toggleFav("one");
	const second = serversync.officialWrite("DELETE", `${path}one/`);
	await flush();
	assert.equal(seen.length, 1);
	gate.resolve();
	await Promise.all([first, second]);
	assert.deepEqual(
		seen.map(([method]) => method),
		["PUT", "POST", "PUT", "DELETE"]
	);
	assert.equal(seen[1][2], JSON.stringify({ name: "one" }));
});

test("sign-out rejects late replies and queued operations before sending them", async () => {
	const { serversync, session } = await load();
	mockFetch({
		"/v1/user/": { json: { authenticated: true, username: "Ada", csrf: "token" } },
		"/v1/overlay/": { json: {} }
	});
	await serversync.initServerSync();
	const gate = Promise.withResolvers();
	globalThis.fetch = vi.fn(() => gate.promise);
	const requests = Array.from({ length: 10 }, () => serversync.officialWrite("POST", "/v1/write/lists/", {}));
	const checks = requests.map((p) => assert.rejects(p, /Session changed/));
	await flush();
	session.setServerUser(null);
	gate.resolve({ ok: true, status: 204 });
	await Promise.all(checks);
	assert.equal(fetch.mock.calls.length, 1);
});

test("later drafts survive an earlier successful list and tool response", async () => {
	const { serversync, store } = await load();
	mockFetch({
		"/v1/user/": { json: { authenticated: true, username: "Ada", csrf: "token" } },
		"/v1/overlay/": { json: {} }
	});
	await serversync.initServerSync();
	const { publishList } = await import("../../public_html/lib/core/list-publishing.js");
	const { retryToolPublication } = await import("../../public_html/lib/core/tool-publishing.js");
	const list = { id: "draft", title: "First", description: "", tools: ["a"] };
	const gate = Promise.withResolvers();
	globalThis.fetch = vi.fn(() => gate.promise);
	const writes = [publishList(list, false), retryToolPublication("a", "edit")];
	await flush();
	store.demoListSave({ ...list, title: "Later" });
	store.demoStore.set(store.DEMO_KEYS.toolEdits, { a: { title: "New title" } });
	gate.resolve({ ok: true, status: 204 });
	await Promise.all(writes);
	assert.equal(store.demoListGet("draft").title, "Later");
	assert.equal(store.toolEditsMap().a.title, "New title");
});

for (const signOut of [false, true]) {
	test(`timed-out official writes release actions and ${signOut ? "revoke queued work on sign-out" : "resume the queue without replay"}`, async () => {
		const { serversync, api, session } = await load();
		const { exclusiveAction, hasPendingActions } = await import("../../public_html/lib/core/failures.js");
		mockFetch({
			"/v1/user/": { json: { authenticated: true, username: "Ada", csrf: "token" } },
			"/v1/overlay/": { json: {} }
		});
		await serversync.initServerSync();
		vi.useFakeTimers();
		try {
			globalThis.fetch = vi
				.fn()
				.mockReturnValueOnce(new Promise(() => {}))
				.mockResolvedValueOnce({ ok: true, status: 204 });
			const send = (title) => serversync.officialWrite("POST", "/v1/write/lists/", { title });
			const completed = Promise.withResolvers();
			exclusiveAction("test-write", async () => {
				await assert.rejects(send("first"), { name: "TimeoutError" });
				completed.resolve();
			})();
			const next = send("next");
			const checked = signOut ? assert.rejects(next, /Session changed/) : next;
			await flush();
			assert.ok(hasPendingActions());
			assert.equal(fetch.mock.calls.length, 1);
			if (signOut) session.setServerUser(null);
			await vi.advanceTimersByTimeAsync(api.WRITE_TIMEOUT_MS);
			await Promise.all([checked, completed.promise]);
			assert.equal(hasPendingActions(), false);
			assert.deepEqual(
				fetch.mock.calls.map(([, options]) => JSON.parse(options.body).title),
				signOut ? ["first"] : ["first", "next"]
			);
			assert.equal(vi.getTimerCount(), 0);
		} finally {
			session.setServerUser(null);
			vi.useRealTimers();
		}
	});
}

function accountRoutes(username, overlay, csrf = "secret") {
	return {
		"/v1/user/": { json: { authenticated: true, username, csrf } },
		"/v1/overlay/": { json: overlay }
	};
}

function storedOverlay(key) {
	return JSON.parse(localStorage.getItem(`thdemo:v2:Ada:${key}`));
}

test("unattested legacy drafts stay inactive and account data disappears before rendering any transition", async () => {
	const { serversync, session, store, api } = await load();
	const { normalizeTool } = await import("../../public_html/lib/core/tool-normalizer.js");
	const legacy = '{"tool":{"title":"Unverified"}}';
	localStorage.setItem("thdemo:toolEdits", legacy);
	localStorage.setItem("toolhub-context", '{"role":"editor"}');
	const title = () => normalizeTool({ name: "tool", title: "Public" }).title;
	assert.equal(title(), "Public");
	mockFetch(accountRoutes("Ada", { favorites: ["private"], toolEdits: { tool: { title: "Private" } } }));
	await serversync.initServerSync();
	assert.equal(title(), "Private");
	assert.ok(localStorage.getItem("thdemo:v2:Ada:toolEdits"));
	session.setAuthRender(() => {
		if (!session.signedIn()) {
			assert.deepEqual(store.favNames(), []);
			assert.equal(title(), "Public");
		}
	});
	const gate = Promise.withResolvers();
	const calls = mockFetch(accountRoutes("Ada:2", gate.promise));
	const pending = serversync.initServerSync();
	assert.equal(session.serverSession().phase, "pending");
	assert.equal(title(), "Public");
	await vi.waitFor(() => assert.equal(session.serverSession().phase, "hydrating"));
	assert.equal(title(), "Public");
	assert.equal(store.toggleFav("blocked"), null);
	gate.resolve({ toolEdits: { broken: null } });
	assert.equal(await pending, true);
	assert.equal(title(), "Public");
	assert.deepEqual(store.favNames(), []);
	store.toggleFav("mine");
	assert.deepEqual(store.favNames(), ["mine"]);
	await flush();
	assert.equal(
		calls.some(({ opts }) => opts.method === "PUT"),
		false
	);
	const next = mockFetch({
		...accountRoutes("Ada:2", { favorites: ["new"] }, "second"),
		"/v1/overlay/favorites": { json: { ok: true } }
	});
	await serversync.initServerSync();
	store.toggleFav("other");
	await flush();
	const request = next.find(({ opts }) => opts.method === "PUT");
	assert.equal(request.opts.headers["X-CSRF-Token"], "second");
	assert.deepEqual(JSON.parse(request.opts.body), ["mine", "new", "other"]);
	store.demoStore.clearAll();
	assert.deepEqual(store.favNames(), []);
	session.setServerUser(null);
	assert.equal(store.demoStore.set("favorites", ["blocked"]), false);
	assert.equal(store.demoStore.remove("toolEdits"), false);
	store.demoStore.clearAll();
	api.clearApiCache();
	assert.equal(localStorage.getItem("thdemo:v2:Ada:toolEdits"), null);
	assert.equal(localStorage.getItem("thdemo:toolEdits"), legacy);
	assert.equal(localStorage.getItem("toolhub-context"), '{"role":"editor"}');
});

test("blank usernames cannot claim an overlay and a missing token cannot send it", async () => {
	const { serversync, store, session } = await load();
	for (const name of ["", "  ", undefined]) {
		const calls = mockFetch(accountRoutes(name, { favorites: ["unknown"] }));
		assert.equal(await serversync.initServerSync(), false);
		assert.equal(session.signedIn(), false);
		assert.equal(
			calls.some(({ url }) => url === "/v1/overlay/"),
			false
		);
	}
	const calls = mockFetch(accountRoutes("Ada", { favorites: [] }, ""));
	await serversync.initServerSync();
	store.toggleFav("local");
	await flush();
	assert.equal(
		calls.some(({ opts }) => opts.method === "PUT"),
		false
	);
});

test("failed collection writes survive reload and merge touched rows and deletions into the new baseline", async () => {
	const { serversync, store, session, api } = await load();
	const original = {
		favorites: ["remove", "old"],
		lists: [{ id: 1, title: "remove" }],
		crawlerUrls: [{ url: "https://remove" }],
		toolNew: { draft: { title: "old" } },
		toolEdits: { discarded: {}, kept: { title: "old" } },
		toolAnnos: {},
		revisions: [],
		auditlogs: []
	};
	const changed = {
		favorites: ["old", "mine"],
		lists: [{ id: "local", title: "mine" }],
		crawlerUrls: [{ url: "https://mine" }],
		toolNew: { draft: { title: "mine" } },
		toolEdits: { kept: { title: "old" } },
		toolAnnos: { ["__proto__"]: { license: "mine" } },
		revisions: [{ id: "local" }],
		auditlogs: [{ id: "local" }]
	};
	const routes = accountRoutes("Ada", original);
	for (const key of Object.keys(original)) {
		routes[`/v1/overlay/${key}`] = { ok: false, status: key === "toolEdits" ? 409 : 503, json: {} };
	}
	const calls = mockFetch(routes);
	await serversync.initServerSync();
	for (const [key, value] of Object.entries(changed)) {
		assert.equal(store.demoStore.set(key, value), true);
		assert.ok(storedOverlay(key).pending.version);
	}
	const before = Object.keys(localStorage)
		.filter((key) => key.startsWith("thdemo:"))
		.map((key) => [key, localStorage.getItem(key)]);
	api.clearApiCache();
	await vi.waitFor(() => assert.equal(calls.filter(({ opts }) => opts.method === "PUT").length, 8));
	for (const [key, value] of before) assert.equal(localStorage.getItem(key), value);
	for (const { url, opts } of calls.filter(({ opts }) => opts.method === "PUT")) {
		assert.deepEqual(JSON.parse(opts.body), changed[url.split("/").at(-1)]);
	}
	session.setServerUser(null);
	const fresh = await load();
	const remote = {
		...original,
		favorites: ["remove", "server"],
		lists: [...original.lists, { id: "server" }],
		crawlerUrls: [...original.crawlerUrls, { url: "https://server" }],
		toolNew: {},
		toolEdits: { discarded: {}, kept: { title: "server" } },
		revisions: [{ id: "server" }]
	};
	const pulls = mockFetch(accountRoutes("Ada", remote));
	await fresh.serversync.initServerSync();
	assert.deepEqual(fresh.store.favNames(), ["mine", "server"]);
	assert.deepEqual(fresh.store.demoLists(), [...changed.lists, { id: "server" }]);
	assert.deepEqual(fresh.store.crawlerUrls(), [...changed.crawlerUrls, { url: "https://server" }]);
	assert.deepEqual(fresh.store.toolNewMap(), changed.toolNew);
	assert.deepEqual(fresh.store.toolEditsMap(), { kept: { title: "server" } });
	assert.deepEqual(fresh.store.toolAnnosMap(), changed.toolAnnos);
	assert.deepEqual(fresh.store.demoFeed("revisions"), [{ id: "local" }, { id: "server" }]);
	assert.deepEqual(fresh.store.demoFeed("auditlogs"), changed.auditlogs);
	assert.equal(
		pulls.some(({ opts }) => opts.method === "PUT"),
		false
	);
});

test("an earlier success cannot acknowledge a later edit or a renewed session", async () => {
	const { serversync, store } = await load();
	const gates = [Promise.withResolvers(), Promise.withResolvers()];
	mockFetch(accountRoutes("Ada", { favorites: [] }));
	await serversync.initServerSync();
	let writes = 0;
	globalThis.fetch = vi.fn(async () => gates[writes++].promise);
	store.toggleFav("first");
	const first = storedOverlay("favorites").pending.version;
	store.toggleFav("second");
	const second = storedOverlay("favorites").pending.version;
	assert.notEqual(second, first);
	gates[0].resolve({ ok: true, status: 204 });
	await vi.waitFor(() => assert.equal(writes, 2));
	assert.equal(storedOverlay("favorites").pending.version, second);
	const calls = mockFetch({
		...accountRoutes("Ada", { favorites: ["remote"] }, "renewed"),
		"/v1/overlay/favorites": { json: { ok: true } }
	});
	await serversync.initServerSync();
	const renewed = storedOverlay("favorites").pending.version;
	assert.notEqual(renewed, second);
	gates[1].resolve({ ok: true, status: 204 });
	await new Promise((resolve) => setTimeout(resolve, 0));
	assert.equal(storedOverlay("favorites").pending.version, renewed);
	assert.deepEqual(store.favNames(), ["first", "second", "remote"]);
	store.toggleFav("third");
	await vi.waitFor(() => assert.equal(storedOverlay("favorites").pending, undefined));
	assert.equal(calls.filter(({ opts }) => opts.method === "PUT").length, 1);
	mockFetch(accountRoutes("Ada", { favorites: [] }));
	await serversync.initServerSync();
	assert.deepEqual(store.favNames(), []);
});

test("quota failure and unreadable local versions disable replacement without damaging pending data", async () => {
	const { serversync, store } = await load();
	const key = "thdemo:v2:Ada:toolNew";
	const damaged = JSON.stringify({ value: { draft: {} }, pending: { ids: false } });
	localStorage.setItem(key, damaged);
	const calls = mockFetch(accountRoutes("Ada", { favorites: ["server"], toolNew: {}, lists: [] }));
	const original = localStorage.setItem.bind(localStorage);
	const save = vi.spyOn(localStorage, "setItem").mockImplementation((name, value) => {
		if (name.endsWith(":favorites")) throw new Error("quota");
		original(name, value);
	});
	try {
		await serversync.initServerSync();
	} finally {
		save.mockRestore();
	}
	store.toggleFav("local");
	assert.equal(store.demoStore.set("toolNew", {}), false);
	assert.equal(localStorage.getItem(key), damaged);
	store.demoListSave({ id: "mine", title: "List", tools: [] });
	await flush();
	assert.deepEqual(
		calls.filter(({ opts }) => opts.method === "PUT").map(({ url }) => url),
		["/v1/overlay/lists"]
	);
	mockFetch(accountRoutes("Ada", null));
	await serversync.initServerSync();
	assert.deepEqual(store.favNames(), ["local"]);
	store.toggleFav("again");
	await flush();
	assert.deepEqual(store.favNames(), ["local", "again"]);
});

test("a synchronous failure listener retiring the session prevents a late authenticated render", async () => {
	const { serversync, session } = await load();
	mockFetch(accountRoutes("Ada", null));
	window.addEventListener("toolhub:operation-failed", () => session.setServerUser(null), { once: true });
	assert.equal(await serversync.initServerSync(), false);
	assert.equal(session.signedIn(), false);
});

test("account deletion retires queued overlay writes even if the same collection is recreated", async () => {
	const { serversync, store } = await load();
	const calls = mockFetch(accountRoutes("Ada", { favorites: ["private"] }));
	await serversync.initServerSync();
	store.toggleFav("blocked");
	store.demoStore.clearAll();
	store.toggleFav("fresh");
	await vi.waitFor(() => assert.equal(calls.filter(({ opts }) => opts.method === "PUT").length, 1));
	assert.equal(calls.find(({ opts }) => opts.method === "PUT").opts.body, '["fresh"]');
});

test("clearing a collection preserves tombstones on a failed PUT and retains unrelated new rows", async () => {
	const { serversync, store } = await load();
	const before = { favorites: ["old"], toolEdits: { old: {} } };
	const calls = mockFetch(accountRoutes("Ada", before));
	await serversync.initServerSync();
	store.demoStore.remove("favorites");
	store.demoStore.remove("toolEdits");
	await vi.waitFor(() => assert.equal(calls.filter(({ opts }) => opts.method === "PUT").length, 2));
	mockFetch(accountRoutes("Ada", { favorites: ["old", "new"], toolEdits: { old: {}, new: {} } }));
	await serversync.initServerSync();
	assert.deepEqual(store.favNames(), ["new"]);
	assert.deepEqual(store.toolEditsMap(), { new: {} });
});

test("native logout removes clean collections and keeps only unsent records and deletions", async () => {
	const { serversync, session, store } = await load();
	const overlay = {
		lists: [{ id: "synced" }],
		favorites: ["clean", "deleted"],
		toolEdits: { public: { title: "Clean" }, draft: { title: "Earlier" } }
	};
	const calls = mockFetch(accountRoutes("Ada", overlay));
	await serversync.initServerSync();
	store.toggleFav("deleted");
	store.toggleFav("mine");
	store.demoStore.set("toolEdits", { ...overlay.toolEdits, draft: { title: "Mine" } });
	const render = vi.fn();
	session.setAuthRender(render);
	session.retireServerSession();
	await flush();
	assert.equal(
		calls.some(({ opts }) => opts.method === "PUT"),
		false
	);
	assert.equal(session.signedIn(), false);
	assert.equal(render.mock.calls.length, 0);
	assert.equal(storedOverlay("lists"), null);
	assert.deepEqual(storedOverlay("favorites").value, ["mine"]);
	assert.deepEqual(storedOverlay("favorites").pending.ids, ["deleted", "mine"]);
	assert.deepEqual(storedOverlay("toolEdits").value, { draft: { title: "Mine" } });
	assert.equal(localStorage.getItem("toolhub-overlay-owner:v1"), null);
	mockFetch(accountRoutes("Ada", overlay));
	await serversync.initServerSync();
	assert.deepEqual(store.favNames(), ["mine", "clean"]);
	assert.deepEqual(store.toolEditsMap(), { public: { title: "Clean" }, draft: { title: "Mine" } });
});

test("peer logout, reauthentication and account changes revoke late writes and reads without granting access", async () => {
	const key = "toolhub-overlay-owner:v1";
	const first = await load();
	const second = await load();
	const calls = mockFetch(accountRoutes("Ada", { favorites: ["private"] }));
	await first.serversync.initServerSync();
	await second.serversync.initServerSync();
	first.store.toggleFav("queued");
	second.session.retireServerSession();
	// The marker is checked synchronously, before a queued storage event.
	assert.equal(first.store.toggleFav("stale"), null);
	assert.deepEqual(first.store.favNames(), []);
	assert.equal(first.session.onSessionStorage({ key }), false);
	assert.equal(first.session.signedIn(), false);
	assert.equal(
		calls.some(({ opts }) => opts.method === "PUT"),
		false
	);
	mockFetch(accountRoutes("Ada", { favorites: [] }));
	await second.serversync.initServerSync();
	assert.equal(first.session.onSessionStorage({ key }), true);
	assert.equal(first.session.signedIn(), false);
	await first.serversync.initServerSync();
	const delayed = Promise.withResolvers();
	mockFetch(accountRoutes("Ada", delayed.promise));
	const pending = first.serversync.initServerSync();
	await vi.waitFor(() => assert.equal(first.session.serverSession().phase, "hydrating"));
	mockFetch(accountRoutes("Bea", { favorites: ["new"] }));
	await second.serversync.initServerSync();
	assert.equal(first.session.onSessionStorage({ key: "toolhub-context" }), false);
	assert.equal(first.session.onSessionStorage({ key }), true);
	delayed.resolve({ favorites: ["stale"] });
	assert.equal(await pending, false);
	assert.equal(first.session.signedIn(), false);
	assert.deepEqual(second.store.favNames(), ["new"]);
	assert.deepEqual(storedOverlay("favorites").value, ["queued"]);
});

test("guest boot after full navigation retires the previous user's clean copy", async () => {
	const first = await load();
	mockFetch(accountRoutes("Ada", { favorites: ["private"] }));
	await first.serversync.initServerSync();
	const guest = await load();
	mockFetch({ "/v1/user/": { json: { authenticated: false } } });
	await guest.serversync.initServerSync();
	assert.equal(storedOverlay("favorites"), null);
	assert.equal(first.store.toggleFav("stale"), null);
});

test("disabled storage cannot claim an overlay but does not hide a verified login", async () => {
	const { serversync, store, session } = await load();
	const calls = mockFetch(accountRoutes("Ada", { favorites: ["private"] }));
	const save = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
		throw new Error("quota");
	});
	try {
		assert.equal(await serversync.initServerSync(), true);
		assert.equal(session.serverUserName(), "Ada");
		assert.deepEqual(store.favNames(), []);
		assert.equal(store.toggleFav("blocked"), null);
		assert.equal(
			calls.some(({ opts }) => opts.method === "PUT"),
			false
		);
	} finally {
		save.mockRestore();
	}
});

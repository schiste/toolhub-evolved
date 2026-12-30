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
		return { ok: route.ok !== false, json: async () => route.json };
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
		"/v1/user/": { json: { authenticated: true } }, // no username / csrf → empty fallbacks
		"/v1/overlay/": { json: {} } // nothing stored server-side yet
	});
	assert.equal(await serversync.initServerSync(), true);
	store.toggleFav("one"); // PUT /v1/overlay/favorites is unrouted → rejects
	await flush();
	store.toggleFav("two");
	await vi.waitFor(() => assert.equal(calls.filter((c) => c.opts.method === "PUT").length, 2));
	const puts = calls.filter((c) => c.opts.method === "PUT");
	assert.equal(puts.length, 2); // the chain survived the first failure
	assert.equal(puts[0].opts.headers["X-CSRF-Token"], "");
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
		"/v1/overlay/": { json: {} }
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
		"/v1/overlay/": { json: {} }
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

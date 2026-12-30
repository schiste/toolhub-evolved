// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";

const h = vi.hoisted(() => ({
	backendGetJson: vi.fn(),
	backendWriteJson: vi.fn(),
	serverWrite: vi.fn(),
	signedIn: vi.fn()
}));
vi.mock("../../public_html/lib/core/api.js", async (original) => ({
	...(await original()),
	backendGetJson: h.backendGetJson,
	backendWriteJson: h.backendWriteJson
}));
vi.mock("../../public_html/lib/core/serversync.js", async (original) => ({
	...(await original()),
	serverWrite: h.serverWrite
}));
vi.mock("../../public_html/lib/core/session.js", async (original) => ({
	...(await original()),
	signedIn: h.signedIn
}));

import { viewDigests } from "../../public_html/views/digests.js";

const edition = {
	cadence: "daily",
	editionKey: "2026-08-12",
	periodStart: "2026-08-12T00:00:00Z",
	title: "Toolhub Daily — 12 August 2026",
	introduction: "Two focused additions for editors.",
	toolCount: 1,
	html: '<article class="digest-entry"><h1>Toolhub Daily</h1></article>',
	metaPageUrl: "https://meta.wikimedia.org/wiki/Toolhub/Digest/Daily/2026-08-12",
	tools: [{ name: "example" }]
};

beforeEach(() => {
	document.body.innerHTML = "";
	h.backendGetJson.mockReset();
	h.backendWriteJson.mockReset();
	h.serverWrite.mockReset();
	h.signedIn.mockReset().mockReturnValue(false);
});

test("archive is a date-led editorial stream with cadence RSS and signed-out CTA", async () => {
	h.backendGetJson.mockResolvedValue({ editions: [edition] });

	const view = await viewDigests("daily");

	assert.deepEqual(view.styles, ["/styles/digests.css"]);
	assert.match(view.html, /Toolhub Digest/);
	assert.match(view.html, /August 12, 2026/);
	assert.match(view.html, /1 tool added/);
	assert.match(view.html, /feeds\/digests\/daily\.xml/);
	assert.match(view.html, /Sign in to subscribe/);
	assert.deepEqual(
		h.backendGetJson.mock.calls.map(([path]) => path),
		["/v1/digests/?cadence=daily"]
	);
});

test("edition detail renders frozen server HTML and canonical Meta link", async () => {
	h.backendGetJson.mockResolvedValue(edition);

	const view = await viewDigests("daily", "2026-08-12");

	assert.match(view.html, /<article class="digest-entry">/);
	assert.match(view.html, /Read on Meta-Wiki/);
	assert.match(view.html, /meta\.wikimedia\.org/);
});

test("historical website edition renders as an ordinary entry without claiming Meta publication", async () => {
	h.backendGetJson.mockResolvedValue({
		...edition,
		metaPageUrl: "",
		html: '<article class="digest-entry"><footer>Author: LiftWing Qwen</footer></article>'
	});

	const view = await viewDigests("daily", "2026-08-12");

	assert.match(view.html, /Author: LiftWing Qwen/);
	assert.doesNotMatch(view.html, /Read on Meta-Wiki/);
	assert.doesNotMatch(view.html, /preview/i);
});

test("signed-in talk-page form sends cadence and wiki through the CSRF server writer", async () => {
	h.signedIn.mockReturnValue(true);
	h.backendGetJson.mockImplementation((path) =>
		path.includes("subscriptions") ? Promise.resolve({ subscriptions: [] }) : Promise.resolve({ editions: [] })
	);
	h.serverWrite.mockResolvedValue({ subscription: { confirmed: true } });
	const view = await viewDigests("weekly");
	document.body.innerHTML = view.html;
	view.mount();
	const form = document.querySelector("[data-digest-subscribe]");
	form.querySelector('[value="talk"]').click();
	form.querySelector('[name="wikiDomain"]').value = "fr.wikipedia.org";
	form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

	await vi.waitFor(() => assert.equal(h.serverWrite.mock.calls.length, 1));
	assert.deepEqual(h.serverWrite.mock.calls[0], [
		"POST",
		"/v1/digests/subscriptions/",
		{ channel: "talk", cadence: "weekly", language: "en", wikiDomain: "fr.wikipedia.org" }
	]);
	assert.match(document.body.textContent, /Subscription active/);
});

test("digest detail rejects malformed documents and omits invalid links", async () => {
	h.backendGetJson.mockResolvedValue({ ...edition, title: [] });
	await assert.rejects(viewDigests("daily", "2026-08-12"), /Digest edition not found/);
	h.backendGetJson.mockResolvedValue({ ...edition, html: [] });
	await assert.rejects(viewDigests("daily", "2026-08-12"), /Digest edition not found/);
	h.backendGetJson.mockResolvedValue({ ...edition, metaPageUrl: "javascript:void(0)" });
	const detail = await viewDigests("daily", "2026-08-12");
	assert.doesNotMatch(detail.html, /Read on Meta-Wiki/);
});

test("the archive skips invalid edition identities without hiding valid editions", async () => {
	h.backendGetJson.mockResolvedValue({ editions: [null, { ...edition, editionKey: {} }, edition] });
	const view = await viewDigests("daily");
	assert.equal(view.html.split('class="digest-list__entry"').length, 2);
});

test.each(["confirm", "unsubscribe"])("signed-out %s uses the signed token without a session", async (action) => {
	window.history.replaceState({}, "", "/digests?token=proof%2B1");
	try {
		await viewDigests(undefined, undefined, action);
		assert.deepEqual(h.backendWriteJson.mock.calls, [
			["POST", `/v1/digests/subscriptions/${action}/`, { token: "proof+1" }, ""]
		]);
		assert.equal(h.serverWrite.mock.calls.length, 0);
	} finally {
		window.history.replaceState({}, "", "/");
	}
});

test("older editions and signed-in subscription removal preserve their endpoints", async () => {
	h.signedIn.mockReturnValue(true);
	h.backendGetJson
		.mockResolvedValueOnce({ editions: [edition], pagination: { hasMore: true } })
		.mockResolvedValueOnce({ subscriptions: [{ id: "a/b", cadence: "daily", active: true, channel: "email" }] })
		.mockResolvedValueOnce({ editions: [], pagination: { hasMore: false } });
	h.serverWrite.mockResolvedValue({});
	const view = await viewDigests("daily");
	document.body.innerHTML = view.html;
	view.mount();
	document.querySelector("[data-digest-load-more]").click();
	document.querySelector("[data-delete-subscription]").click();
	await vi.waitFor(() => assert.equal(document.querySelectorAll("[data-digest-load-more]").length, 0));
	assert.equal(h.backendGetJson.mock.calls[2][0], "/v1/digests/?cadence=daily&page=2");
	assert.deepEqual(h.serverWrite.mock.calls, [["DELETE", "/v1/digests/subscriptions/a%2Fb/"]]);
	assert.equal(h.backendWriteJson.mock.calls.length, 0);
});

test("failed subscription removal leaves the action available and requests visible feedback", async () => {
	h.signedIn.mockReturnValue(true);
	h.backendGetJson.mockResolvedValueOnce({ editions: [edition] }).mockResolvedValueOnce({
		subscriptions: [{ id: "private", cadence: "daily", active: true, channel: "email" }]
	});
	h.serverWrite.mockRejectedValueOnce(new Error("private failure"));
	const view = await viewDigests("daily");
	document.body.innerHTML = view.html;
	view.mount();
	const button = document.querySelector("[data-delete-subscription]");
	const failed = vi.fn();
	window.addEventListener("toolhub:operation-failed", failed, { once: true });
	button.click();
	assert.equal(button.disabled, true);
	await vi.waitFor(() => assert.equal(failed.mock.calls.length, 1));
	assert.equal(button.disabled, false);
	assert.equal(button.isConnected, true);
	assert.deepEqual(failed.mock.calls[0][0].detail, { operation: "remove-digest-subscription", visible: true });
});

test("subscription writes exclude simultaneous submits and cannot remove a new mount's row", async () => {
	h.signedIn.mockReturnValue(true);
	h.backendGetJson.mockResolvedValueOnce({ editions: [] }).mockResolvedValueOnce({
		subscriptions: [{ id: "keep", cadence: "daily", active: true, channel: "email" }]
	});
	const pending = Promise.withResolvers();
	h.serverWrite.mockReturnValue(pending.promise);
	const view = await viewDigests("daily");
	document.body.innerHTML = view.html;
	view.mount();
	document.querySelector("[data-delete-subscription]").click();
	document.querySelector("[data-digest-subscribe]").dispatchEvent(new Event("submit"));
	document.body.innerHTML = view.html;
	pending.resolve({});
	await new Promise((resolve) => setTimeout(resolve, 0));
	assert.equal(h.serverWrite.mock.calls.length, 1);
	assert.ok(document.querySelector("[data-delete-subscription]"));
});

test("duplicate archive events cannot append a page twice", async () => {
	const page = Promise.withResolvers();
	h.backendGetJson
		.mockResolvedValueOnce({ editions: [edition], pagination: { hasMore: true } })
		.mockReturnValue(page.promise);
	const view = await viewDigests("daily");
	document.body.innerHTML = view.html;
	view.mount();
	const more = document.querySelector("[data-digest-load-more]");
	more.dispatchEvent(new MouseEvent("click"));
	more.dispatchEvent(new MouseEvent("click"));
	page.resolve({ editions: [{ ...edition, editionKey: "2026-08-11" }] });
	await vi.waitFor(() => assert.equal(more.isConnected, false));
	assert.equal(h.backendGetJson.mock.calls.length, 2);
	assert.equal(document.querySelectorAll(".digest-list__entry").length, 2);
});

test("route exit cancels older editions and leaves the outgoing controls untouched", async () => {
	const pending = Promise.withResolvers();
	h.backendGetJson
		.mockResolvedValueOnce({ editions: [edition], pagination: { hasMore: true } })
		.mockReturnValueOnce(pending.promise);
	const view = await viewDigests("daily");
	document.body.innerHTML = view.html;
	view.mount();
	const button = document.querySelector("[data-digest-load-more]");
	button.click();
	const before = button.outerHTML;
	document.dispatchEvent(new Event("toolhub:route-render-start"));
	const signal = h.backendGetJson.mock.calls.at(-1)[1];
	assert.ok(signal.aborted);
	pending.reject(signal.reason);
	await new Promise((resolve) => setTimeout(resolve, 0));
	assert.equal(button.outerHTML, before);
});

// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";

const h = vi.hoisted(() => ({ backendGetJson: vi.fn(), serverWrite: vi.fn() }));

vi.mock("../../public_html/lib/core/api.js", async (importOriginal) => {
	const actual = await importOriginal();
	return { ...actual, backendGetJson: h.backendGetJson };
});
vi.mock("../../public_html/lib/core/serversync.js", async (importOriginal) => {
	const actual = await importOriginal();
	return { ...actual, serverWrite: h.serverWrite };
});

const { closeClaimDrawer, openClaimDrawer } = await import("../../public_html/lib/organisms/claim-drawer.js");
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function options(claims = []) {
	return {
		claims,
		options: [
			{
				method: "author_display_name",
				relationship: "author",
				available: true,
				authorNames: ["Ada Lovelace"]
			}
		]
	};
}

beforeEach(() => {
	closeClaimDrawer();
	document.querySelector("[data-claim-drawer]")?.remove();
	document.body.className = "";
	vi.clearAllMocks();
});

test("claim drawer creates a listed-author association without internal relationship options", async () => {
	h.backendGetJson.mockResolvedValue(options());
	h.serverWrite.mockResolvedValue({ claims: [{ id: 1 }] });
	await openClaimDrawer("ada-tool");
	assert.ok(document.body.classList.contains("claim-drawer-open"));
	assert.ok(document.body.textContent.includes("I am a listed author"));
	assert.ok(document.body.textContent.includes("Associate this name"));
	assert.ok(!document.body.textContent.includes("record authority"));

	const form = document.querySelector('[data-claim-method="author_display_name"]');
	form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
	await tick();
	assert.deepEqual(h.serverWrite.mock.calls[0], [
		"POST",
		"/v1/tools/ada-tool/claims/",
		{ method: "author_display_name", authorName: "Ada Lovelace" }
	]);
	assert.equal(h.backendGetJson.mock.calls.length, 2);
});

test("claim drawer can verify and revoke active proof rows", async () => {
	h.backendGetJson.mockResolvedValue(
		options([
			{
				id: 9,
				toolName: "ada-tool",
				authorName: "Ada",
				requestedRelationship: "maintainer",
				verificationMethod: "toolinfo_url_control",
				verificationStatus: "unverified",
				evidenceUrl: "https://example.org/toolinfo.json"
			}
		])
	);
	h.serverWrite.mockResolvedValue({ ok: true });
	await openClaimDrawer("ada-tool");
	const verify = document.querySelector('[data-claim-verify="9"]');
	verify.setAttribute("data-claim-verify", "");
	verify.click();
	assert.equal(h.serverWrite.mock.calls.length, 0);
	verify.setAttribute("data-claim-verify", "9");
	verify.click();
	await tick();
	assert.deepEqual(h.serverWrite.mock.calls[0], ["POST", "/v1/claims/9/verify/"]);
	document.querySelector('[data-claim-revoke="9"]').click();
	await tick();
	assert.deepEqual(h.serverWrite.mock.calls[1], ["DELETE", "/v1/claims/9/"]);
});

test("claim drawer ignores an older tool response after a newer tool is opened", async () => {
	let resolveFirst;
	const firstResponse = new Promise((resolve) => {
		resolveFirst = resolve;
	});
	h.backendGetJson.mockReturnValueOnce(firstResponse).mockResolvedValueOnce(options());

	const firstOpen = openClaimDrawer("first-tool");
	await openClaimDrawer("second-tool");
	resolveFirst(
		options([
			{
				id: 1,
				authorName: "Wrong stale person",
				verificationMethod: "author_display_name",
				verificationStatus: "unverified"
			}
		])
	);
	await firstOpen;

	assert.deepEqual(h.backendGetJson.mock.calls, [
		["/v1/tools/first-tool/claim-options/"],
		["/v1/tools/second-tool/claim-options/"]
	]);
	assert.ok(!document.body.textContent.includes("Wrong stale person"));
});

test("claim drawer limits actions to valid claim ids and recognized proof methods", async () => {
	const data = options([
		{ id: "bad/route", verificationMethod: "author_display_name" },
		null,
		{
			id: 12,
			verificationMethod: "toolforge_maintainer",
			verificationStatus: "verified",
			requestedRelationship: "maintainer"
		}
	]);
	data.options.push(
		null,
		{ method: "constructor", available: true },
		{ method: "toolinfo_url_control", available: "false" }
	);
	h.backendGetJson.mockResolvedValue(data);
	await openClaimDrawer("tool");
	assert.ok(document.querySelector('[data-claim-verify="12"]'));
	assert.equal(document.querySelectorAll("[data-claim-revoke]").length, 1);
	assert.ok(document.querySelector('[data-claim-method="author_display_name"]'));
	assert.equal(document.querySelector('[data-claim-method="constructor"]'), null);
	assert.equal(document.querySelector('[data-claim-method="toolinfo_url_control"] button:enabled'), null);
});

test("claim drawer displays the backend token as text and accepts the legacy challenge shape", async () => {
	h.backendGetJson.mockResolvedValue({ claims: [], options: [{ method: "toolinfo_url_control", available: true }] });
	await openClaimDrawer("ada-tool");
	for (const [challenge, expected] of [
		[{ field: "field-name", token: "test<value>", challengeToken: "ignored" }, "test<value>"],
		[{ challengeToken: "legacy" }, "legacy"],
		[{ token: 42 }, undefined]
	]) {
		h.serverWrite.mockResolvedValueOnce({ challenge });
		const form = document.querySelector('[data-claim-method="toolinfo_url_control"]');
		form.querySelector("input").value = "https://tools.example/toolinfo.json";
		form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
		await tick();
		assert.equal(document.querySelector(".claim-challenge code")?.textContent, expected);
	}
});

test("a claim in progress excludes conflicting actions but leaves close available", async () => {
	h.backendGetJson.mockResolvedValue(
		options([
			{
				id: 9,
				toolName: "ada-tool",
				verificationMethod: "toolinfo_url_control",
				verificationStatus: "unverified"
			}
		])
	);
	const pending = Promise.withResolvers();
	h.serverWrite.mockReturnValue(pending.promise);
	await openClaimDrawer("ada-tool");
	document.querySelector("[data-claim-verify]").click();
	document.querySelector("[data-claim-revoke]").click();
	document
		.querySelector("[data-claim-method]")
		.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
	document.querySelector("[data-claim-close]").click();
	pending.resolve({});
	await tick();
	assert.equal(h.serverWrite.mock.calls.length, 1);
	assert.equal(h.backendGetJson.mock.calls.length, 1);
	assert.equal(document.querySelector("[data-claim-drawer]").getAttribute("aria-hidden"), "true");
});

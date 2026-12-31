// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";

vi.mock("../../public_html/lib/core/serversync.js", async (importActual) => ({
	...(await importActual()),
	serverWrite: vi.fn()
}));
vi.mock("../../public_html/lib/core/diagnostics.js", async (importActual) => ({
	...(await importActual()),
	pageDiagnostics: vi.fn(() => ({
		path: "/tools/example",
		url: "https://toolhub-evolved.local/tools/example",
		console: [{ level: "error", message: "page failure", at: Date.now() }],
		errors: [],
		viewport: { width: 1200, height: 800 }
	}))
}));

import { setServerUser } from "../../public_html/lib/core/session.js";
import { serverWrite } from "../../public_html/lib/core/serversync.js";
import {
	clearIssueContext,
	initIssueDrawer,
	setIssueContext,
	syncIssueReportTrigger
} from "../../public_html/lib/organisms/issue-drawer.js";

function shell() {
	document.body.innerHTML = `
		<a data-issue-external href="https://github.com/schiste/toolhub-evolved/issues">External</a>
		<button data-issue-trigger data-issue-trigger-public type="button"><span class="issue-report-fab__icon"></span>Report</button>
		<button data-issue-trigger data-issue-trigger-authenticated type="button">Report from account</button>
		<aside class="issue-drawer hidden" id="issue-drawer" aria-hidden="true">
			<div role="dialog"><h2 id="issue-drawer-title">Report</h2><button data-issue-close type="button">Close</button><div id="issue-drawer-body"></div></div>
		</aside>`;
	initIssueDrawer();
}

beforeEach(() => {
	setServerUser("Reporter");
	serverWrite.mockReset();
	clearIssueContext();
	shell();
});

test("authenticated trigger replaces the external issue link", () => {
	syncIssueReportTrigger();
	assert.equal(document.querySelector("[data-issue-trigger]").hidden, false);
	assert.equal(document.querySelector("[data-issue-trigger-authenticated]").hidden, false);
	assert.equal(document.querySelector("[data-issue-external]").hidden, true);
	setServerUser(null);
	syncIssueReportTrigger();
	assert.equal(document.querySelector("[data-issue-trigger-public]").hidden, false);
	assert.equal(document.querySelector("[data-issue-trigger-authenticated]").hidden, true);
	assert.equal(document.querySelector("[data-issue-external]").hidden, false);
});

test("signed-out floating trigger opens the Wikimedia sign-in prompt", async () => {
	setServerUser(null);
	syncIssueReportTrigger();
	document.querySelector("[data-issue-trigger-public]").click();
	await vi.dynamicImportSettled();
	assert.match(document.querySelector("#issue-drawer-body").textContent, /Sign in to report an issue/);
	assert.equal(document.querySelector("#issue-drawer-body a").getAttribute("href"), "/login");
});

test("drawer collects context, requires review, then publishes the approved report", async () => {
	setIssueContext(() => ({ kind: "tool", name: "example" }));
	serverWrite.mockResolvedValue({ number: 42, url: "https://github.com/schiste/toolhub-evolved/issues/42" });
	const trigger = document.querySelector("[data-issue-trigger-public]");
	trigger.click();
	await vi.dynamicImportSettled();
	assert.equal(document.body.classList.contains("issue-drawer-open"), true);
	assert.match(document.querySelector("#issue-drawer-body").textContent, /Console entries/);
	document.querySelector("[name=title]").value = "Broken example";
	document.querySelector("[name=description]").value = "The example page failed to load.";
	document.querySelector("[data-issue-form]").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
	assert.match(document.querySelector("#issue-drawer-body").textContent, /Check the public issue/);
	document.querySelector("[data-issue-publish]").click();
	await new Promise((resolve) => setTimeout(resolve, 0));
	assert.equal(serverWrite.mock.calls[0][0], "POST");
	assert.equal(serverWrite.mock.calls[0][1], "/v1/issue-reports/");
	assert.equal(serverWrite.mock.calls[0][2].approved, true);
	assert.equal(serverWrite.mock.calls[0][2].context.custom.name, "example");
	assert.match(document.querySelector("#issue-drawer-body").textContent, /Issue published/);
});

test("issue context is a sanitized snapshot even with console collection off", async () => {
	const custom = {
		kind: "tool",
		name: "example",
		url: "https://example.org/tools?search=private-query#private-anchor",
		nested: [{ csrfToken: "private-token", enabled: true }]
	};
	setIssueContext(() => custom);
	serverWrite.mockResolvedValue({ number: 7, url: "https://example.org/issues/7" });
	document.querySelector("[data-issue-trigger-public]").click();
	await vi.dynamicImportSettled();
	document.querySelector("[name=includeConsole]").checked = false;
	document.querySelector("[name=title]").value = "Public title";
	document.querySelector("[name=description]").value = "Public body";
	document.querySelector("[data-issue-form]").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
	const preview = document.querySelector(".issue-drawer__context-json").textContent;
	assert.doesNotMatch(preview, /private-/);
	assert.equal(custom.nested[0].csrfToken, "private-token");
	custom.nested[0].enabled = false;
	document.querySelector("[data-issue-publish]").click();
	await new Promise((resolve) => setTimeout(resolve, 0));
	const report = serverWrite.mock.calls[0][2];
	assert.equal(report.title, "Public title");
	assert.equal(report.description, "Public body");
	assert.deepEqual(report.context.console, []);
	assert.deepEqual(report.context.errors, []);
	assert.equal(report.context.custom.url, "https://example.org/tools");
	assert.equal(report.context.custom.nested[0].enabled, true);
	assert.equal(JSON.stringify(report.context, null, 2), preview);
});

test("report text and consent survive review and editing without creating markup", async () => {
	const title = "A <b>title</b> & notes";
	const description = "Review <em>these</em> details";
	setIssueContext(() => ({ label: "<strong>context</strong>" }));
	document.querySelector("[data-issue-trigger-public]").click();
	await vi.dynamicImportSettled();
	document.querySelector("[name=title]").value = title;
	document.querySelector("[name=description]").value = description;
	document.querySelector("[name=includeConsole]").checked = true;
	document.querySelector("[data-issue-form]").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
	const preview = document.querySelector(".issue-drawer__review");
	assert.equal(preview.querySelector("b,em,strong"), null);
	assert.ok(preview.textContent.includes(title));
	assert.ok(preview.textContent.includes(description));
	assert.ok(preview.textContent.includes("<strong>context</strong>"));
	document.querySelector("[data-issue-back]").click();
	assert.equal(document.querySelector("[name=title]").value, title);
	assert.equal(document.querySelector("[name=description]").value, description);
	assert.equal(document.querySelector("[name=includeConsole]").checked, true);
});

function reviewIssue(title) {
	document.querySelector("[name=title]").value = title;
	document.querySelector("[name=description]").value = "Diagnostic details";
	document.querySelector("[data-issue-form]").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
}

test("a late publication cannot replace a reopened draft", async () => {
	const request = Promise.withResolvers();
	serverWrite.mockReturnValueOnce(request.promise);
	const open = document.querySelector("[data-issue-trigger-public]");
	open.click();
	await vi.dynamicImportSettled();
	reviewIssue("First");
	document.querySelector("[data-issue-publish]").click();
	document.querySelector("[data-issue-close]").click();
	open.click();
	await vi.dynamicImportSettled();
	reviewIssue("Second");
	request.resolve({ number: 9, url: "https://example.org/9" });
	await request.promise;
	assert.equal(document.querySelector("[data-issue-title]").textContent, "Second");
	assert.equal(document.querySelector("[data-issue-publish]").disabled, false);
});

test("back to edit ignores a stale failure and cannot publish without fresh review", async () => {
	const request = Promise.withResolvers();
	serverWrite.mockReturnValueOnce(request.promise);
	document.querySelector("[data-issue-trigger-public]").click();
	await vi.dynamicImportSettled();
	reviewIssue("First");
	document.querySelector("[data-issue-publish]").click();
	document.querySelector("[data-issue-back]").click();
	assert.equal(document.querySelector("[name=title]").value, "First");
	reviewIssue("Updated");
	request.reject(new Error("stale failure"));
	await request.promise.catch(() => undefined);
	assert.equal(document.querySelector("[data-issue-error]").textContent, "");
	assert.equal(document.querySelector("[data-issue-title]").textContent, "Updated");
});

test("only one publish can be pending and a current failure allows retry", async () => {
	const request = Promise.withResolvers();
	serverWrite.mockReturnValueOnce(request.promise).mockResolvedValue({ number: 10, url: "https://example.org/10" });
	document.querySelector("[data-issue-trigger-public]").click();
	await vi.dynamicImportSettled();
	reviewIssue("Retry");
	const button = document.querySelector("[data-issue-publish]");
	button.click();
	assert.equal(button.disabled, true);
	button.disabled = false;
	button.click();
	assert.equal(serverWrite.mock.calls.length, 1);
	request.resolve(null);
	await request.promise;
	assert.match(document.querySelector("[data-issue-error]").textContent, /no issue number/);
	document.querySelector("[data-issue-publish]").click();
	await Promise.resolve();
	assert.equal(serverWrite.mock.calls.length, 2);
	assert.equal(serverWrite.mock.calls[0][2].clientId, serverWrite.mock.calls[1][2].clientId);
	assert.match(document.querySelector("#issue-drawer-body").textContent, /Issue published/);
});

test("an unresolved drawer import cannot open on another route", async () => {
	document.querySelector("[data-issue-trigger-public]").click();
	document.dispatchEvent(new CustomEvent("toolhub:route-render-start"));
	await vi.dynamicImportSettled();
	assert.equal(document.querySelector("#issue-drawer").getAttribute("aria-hidden"), "true");
});
test("signing out discards an open report and its draft", async () => {
	document.querySelector("[data-issue-trigger-public]").click();
	await vi.dynamicImportSettled();
	reviewIssue("Private draft");
	setServerUser(null);
	assert.equal(document.querySelector("#issue-drawer-body").textContent, "");
	assert.equal(document.querySelector("#issue-drawer").getAttribute("aria-hidden"), "true");
});

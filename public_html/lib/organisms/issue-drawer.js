// SPDX-License-Identifier: GPL-3.0-or-later
import { runTask } from "../core/failures.js";
import { publishApprovedIssue } from "../core/issue-report-api.js";
import { $, $$, $input, esc } from "../core/dom.js";
import { backendErrorExplanation } from "../core/api.js";
import { isJsonRecord } from "../core/json.js";
import { diagnosticContext, pageDiagnostics } from "../core/diagnostics.js";
import { t } from "../core/i18n.js";
import { signedIn } from "../core/session.js";
import { oauthAvailable } from "../core/serversync.js";
import { icon } from "../atoms/icon.js";

/**
 * A report being drafted: the form values plus the page context captured when
 * the user moved to review.
 * @typedef {{ title: string, description: string, includeConsole: boolean, context: ReturnType<typeof contextSnapshot>, clientId: string }} IssueDraft
 */

/** @type {(() => Record<string,unknown>) | null} */
let contextProvider = null;
/** @type {HTMLElement | null} */
let lastFocus = null;
/**
 * @typedef {{phase:"publishing",draft:IssueDraft}} Publication
 * @typedef {{phase:"closed"} | {phase:"guest"} | {phase:"editing",draft:IssueDraft|null}
 * | {phase:"review",draft:IssueDraft,message:string} | Publication
 * | {phase:"published",issue:import("../core/server-payloads.js").PublishedIssue}} DrawerState
 */
/** @type {DrawerState} */
let issueDrawerState = { phase: "closed" };

/** @param {() => Record<string,unknown>} provider */
export function setIssueContext(provider) {
	contextProvider = typeof provider === "function" ? provider : null;
}

export function clearIssueContext() {
	contextProvider = null;
}

function newClientId() {
	if (typeof crypto === "object" && typeof crypto.randomUUID === "function") {
		return crypto.randomUUID().replaceAll("-", "");
	}
	return `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`.padEnd(16, "0").slice(0, 64);
}

function drawer() {
	return $("#issue-drawer");
}

function body() {
	return $("#issue-drawer-body");
}

function focusFirst() {
	window.setTimeout(() => $("input, textarea, button", body() ?? undefined)?.focus(), 0);
}

function contextSnapshot(includeConsole = true) {
	const diagnostics = pageDiagnostics();
	if (!includeConsole) {
		diagnostics.console = [];
		diagnostics.errors = [];
	}
	const custom = contextProvider?.();
	return isJsonRecord(custom) ? { ...diagnostics, custom: diagnosticContext(custom) } : diagnostics;
}

/** @param {HTMLElement} target @param {string} selector @param {string} text */
function setText(target, selector, text) {
	const field = $(selector, target);
	if (field) field.textContent = text;
}

/** @param {HTMLElement} target @param {IssueDraft["context"]} context */
function fillSummary(target, context) {
	setText(target, "[data-issue-path]", context.path || "/");
	setText(target, "[data-issue-logs]", String(context.console.length));
	setText(target, "[data-issue-errors]", String(context.errors.length));
}

function contextSummary() {
	return `<dl class="issue-drawer__context-summary">
		<div><dt>${t("issueReport.pageLabel", "Page")}</dt><dd data-issue-path></dd></div>
		<div><dt>${t("issueReport.logsLabel", "Console entries")}</dt><dd data-issue-logs></dd></div>
		<div><dt>${t("issueReport.errorsLabel", "Browser errors")}</dt><dd data-issue-errors></dd></div>
	</dl>`;
}

function formHTML() {
	return `<form class="issue-drawer__form" data-issue-form>
		<div class="issue-drawer__intro">
			<p>${t("issueReport.formIntro", "Describe what went wrong or what could be improved. The page context below will be attached for review.")}</p>
			<p class="issue-drawer__privacy">${t("issueReport.publicNote", "The approved report will be published publicly on GitHub. Review the attached context before publishing.")}</p>
		</div>
		<label class="le__label" for="issue-report-title">${t("issueReport.titleLabel", "Issue title")}
			<input class="le__input" id="issue-report-title" name="title" maxlength="200" required />
		</label>
		<label class="le__label" for="issue-report-description">${t("issueReport.descriptionLabel", "What happened?")}
			<textarea class="le__input" id="issue-report-description" name="description" rows="7" maxlength="12000" required placeholder="${esc(t("issueReport.descriptionPlaceholder", "Tell us what you expected and what happened instead."))}"></textarea>
		</label>
		<label class="le__check issue-drawer__check"><input type="checkbox" name="includeConsole" /> ${t("issueReport.includeConsole", "Include console logs and browser errors for this page")}</label>
		<details class="issue-drawer__context" open>
			<summary class="issue-drawer__context-toggle">${t("issueReport.contextTitle", "Attached page context")}</summary>
			${contextSummary()}
			<p class="le__hint">${t("issueReport.contextHint", "This includes the current URL, browser, viewport, page timings, and recent diagnostics for this route.")}</p>
		</details>
		<div class="issue-drawer__actions">
			<button class="btn btn--outline" type="button" data-issue-close>${icon("close")} ${t("issueReport.cancel", "Cancel")}</button>
			<button class="btn btn--primary" type="submit">${icon("chevronRight")} ${t("issueReport.review", "Review issue")}</button>
		</div>
	</form>`;
}

function loginHTML() {
	const loginHref = oauthAvailable() ? "/oauth/login" : "/login";
	return `<div class="issue-drawer__login">
		<div class="issue-drawer__login-icon" aria-hidden="true">${icon("lifeBuoy")}</div>
		<h3>${t("issueReport.loginTitle", "Sign in to report an issue")}</h3>
		<p>${t("issueReport.loginBody", "Sign in with Wikimedia OAuth so we can associate your report with a verified account and publish it after your review.")}</p>
		<a class="btn btn--primary" href="${loginHref}">${icon("language")} ${t("issueReport.loginAction", "Sign in with Wikimedia OAuth")}</a>
	</div>`;
}

function reviewHTML() {
	return `<div class="issue-drawer__review">
		<p class="issue-drawer__intro">${t("issueReport.reviewIntro", "Check the public issue before it is sent to GitHub.")}</p>
		<div class="issue-drawer__review-block"><div class="issue-drawer__review-label">${t("issueReport.titleLabel", "Issue title")}</div><h3 data-issue-title></h3></div>
		<div class="issue-drawer__review-block"><div class="issue-drawer__review-label">${t("issueReport.descriptionLabel", "What happened?")}</div><p data-issue-description></p></div>
		<details class="issue-drawer__context">
			<summary class="issue-drawer__context-toggle">${t("issueReport.contextTitle", "Attached page context")}</summary>
			${contextSummary()}
			<pre class="issue-drawer__context-json"></pre>
		</details>
		<p class="issue-drawer__privacy">${t("issueReport.publishWarning", "Publishing creates a public GitHub issue in the Toolhub Evolved repository.")}</p>
		<div class="issue-drawer__actions">
			<button class="btn btn--outline" type="button" data-issue-back>${icon("chevronLeft")}${t("issueReport.back", "Back to edit")}</button>
			<button class="btn btn--primary" type="button" data-issue-publish>${icon("report")}${t("issueReport.publish", "Publish issue")}</button>
		</div>
		<p class="issue-drawer__error" data-issue-error role="alert" hidden></p>
	</div>`;
}

/** @param {{ url: string, number: number | string }} result @returns {string} */
function successHTML(result) {
	return `<div class="issue-drawer__success" role="status">
		<div class="issue-drawer__success-icon">${icon("check")}</div>
		<h3>${t("issueReport.successTitle", "Issue published")}</h3>
		<p>${t("issueReport.successBody", "Your report is now available on GitHub.")}</p>
		<a class="btn btn--primary" href="${esc(result.url)}" target="_blank" rel="noopener nofollow">${icon("external")} ${t("issueReport.openIssue", "Open issue #$1", result.number)}</a>
		<button class="btn btn--outline" type="button" data-issue-close>${t("issueReport.close", "Close")}</button>
	</div>`;
}

/** @param {HTMLElement} target @param {IssueDraft | null} draft */
function showForm(target, draft) {
	target.innerHTML = formHTML();
	const title = $input("[name=title]", target);
	const description = $input("[name=description]", target);
	const consent = $input("[name=includeConsole]", target);
	const includeConsole = draft?.includeConsole ?? true;
	if (title) title.value = draft?.title ?? `Report from Toolhub Evolved: ${document.title}`;
	if (description) description.value = draft?.description ?? "";
	if (consent) consent.checked = includeConsole;
	fillSummary(target, contextSnapshot(includeConsole));
	focusFirst();
}

/** @param {DrawerState} next */
function renderIssueDrawer(next) {
	issueDrawerState = next;
	const target = body();
	if (!target) return;
	switch (next.phase) {
		case "closed":
			target.replaceChildren();
			return;
		case "guest":
			target.innerHTML = loginHTML();
			focusFirst();
			return;
		case "editing":
			showForm(target, next.draft);
			return;
		case "review": {
			const { draft } = next;
			target.innerHTML = reviewHTML();
			fillSummary(target, draft.context);
			setText(target, "[data-issue-title]", draft.title);
			setText(target, "[data-issue-description]", draft.description);
			setText(target, ".issue-drawer__context-json", JSON.stringify(draft.context, null, 2));
			setError(next.message);
			focusFirst();
			return;
		}
		case "publishing": {
			const button = $("[data-issue-publish]", target);
			if (button instanceof HTMLButtonElement) button.disabled = true;
			setError("");
			return;
		}
		case "published":
			target.innerHTML = successHTML(next.issue);
			return;
	}
}

function open() {
	const root = drawer();
	if (!root) return;
	lastFocus = /** @type {HTMLElement | null} */ (document.activeElement);
	root.classList.remove("hidden");
	root.setAttribute("aria-hidden", "false");
	document.body.classList.add("issue-drawer-open");
	renderIssueDrawer(signedIn() ? { phase: "editing", draft: null } : { phase: "guest" });
}

function close() {
	const root = drawer();
	if (!root) return;
	root.classList.add("hidden");
	root.setAttribute("aria-hidden", "true");
	document.body.classList.remove("issue-drawer-open");
	renderIssueDrawer({ phase: "closed" });
	lastFocus?.focus();
	lastFocus = null;
}

/** @param {string} message @returns {void} */
function setError(message) {
	const node = $("[data-issue-error]", body() ?? undefined);
	if (!node) return;
	node.textContent = message;
	node.hidden = !message;
}

/** Each attempt owns its completion until Back, Close, or another open replaces it.
 * @param {Publication} attempt
 */
async function publish(attempt) {
	renderIssueDrawer(attempt);
	try {
		const result = await publishApprovedIssue(attempt.draft);
		if (issueDrawerState !== attempt) return;
		if (!result?.number || !result.url) {
			throw new Error(t("issueReport.invalidResponse", "GitHub returned no issue number."));
		}
		renderIssueDrawer({ phase: "published", issue: result });
	} catch (error) {
		if (issueDrawerState !== attempt) return;
		renderIssueDrawer({ phase: "review", draft: attempt.draft, message: backendErrorExplanation(error) });
	}
}

export function syncIssueReportTrigger() {
	const triggers = $$("[data-issue-trigger]");
	const external = $("[data-issue-external]");
	for (const trigger of triggers) {
		trigger.hidden = !trigger.hasAttribute("data-issue-trigger-public") && !signedIn();
	}
	if (external) external.hidden = signedIn();
}

export function initIssueDrawer() {
	const root = drawer();
	if (!root || root.dataset.ready === "1") return;
	root.dataset.ready = "1";
	const fabIcon = $(".issue-report-fab__icon", root.parentElement || document);
	if (fabIcon) fabIcon.innerHTML = icon("lifeBuoy");
	document.addEventListener("click", (event) => {
		const target = /** @type {HTMLElement | null} */ (event.target);
		if (target?.closest("[data-issue-trigger]")) {
			event.preventDefault();
			open();
			return;
		}
		if (target?.closest("[data-issue-close]")) {
			event.preventDefault();
			close();
			return;
		}
		if (target?.closest("[data-issue-back]")) {
			if (issueDrawerState.phase === "review" || issueDrawerState.phase === "publishing") {
				renderIssueDrawer({ phase: "editing", draft: issueDrawerState.draft });
			}
			return;
		}
		if (target?.closest("[data-issue-publish]") && issueDrawerState.phase === "review") {
			runTask("publish-issue", publish({ phase: "publishing", draft: issueDrawerState.draft }));
		}
	});
	root.addEventListener("submit", (event) => {
		if (!(event.target instanceof Element) || !event.target.matches("[data-issue-form]")) return;
		event.preventDefault();
		if (issueDrawerState.phase !== "editing") return;
		const values = readForm();
		if (!values.title || !values.description) return;
		const draft = {
			...values,
			context: contextSnapshot(values.includeConsole),
			clientId: issueDrawerState.draft?.clientId || newClientId()
		};
		renderIssueDrawer({ phase: "review", draft, message: "" });
	});
	document.addEventListener("keydown", (event) => {
		if (event.key === "Escape" && !root.classList.contains("hidden")) close();
	});
	document.addEventListener("toolhub:route-render-start", () => {
		clearIssueContext();
		if (!root.classList.contains("hidden")) close();
	});
	syncIssueReportTrigger();
}

function readForm() {
	const root = body();
	return {
		title: String($input("[name=title]", root ?? undefined)?.value || "").trim(),
		description: String($input("[name=description]", root ?? undefined)?.value || "").trim(),
		includeConsole: Boolean($input("[name=includeConsole]", root ?? undefined)?.checked)
	};
}

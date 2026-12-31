// SPDX-License-Identifier: GPL-3.0-or-later
import { runTask } from "../core/failures.js";
import { $, $$ } from "../core/dom.js";
import { signedIn } from "../core/session.js";
import { onCacheReset } from "../core/cache-lifetime.js";
import { icon } from "../atoms/icon.js";

/** @type {(() => Record<string,unknown>) | null} */
let contextProvider = null;
/** @param {() => Record<string,unknown>} provider */
export function setIssueContext(provider) {
	contextProvider = typeof provider === "function" ? provider : null;
}

export function clearIssueContext() {
	contextProvider = null;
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
	const root = $("#issue-drawer");
	if (!root || root.dataset.ready === "1") return;
	root.dataset.ready = "1";
	const fabIcon = $(".issue-report-fab__icon", root.parentElement || document);
	if (fabIcon) fabIcon.innerHTML = icon("lifeBuoy");

	/** @type {ReturnType<typeof import("./issue-panel.js").createIssuePanel> | undefined} */
	let panel;
	let visit = 0;
	const dismiss = () => {
		visit++;
		if (!root.classList.contains("hidden")) panel?.close();
	};
	const reset = () => {
		if (!root.isConnected) return;
		clearIssueContext();
		dismiss();
	};
	document.addEventListener("click", (event) => {
		if (!root.isConnected || !(event.target instanceof Element) || !event.target.closest("[data-issue-trigger]")) {
			return;
		}
		event.preventDefault();
		if (panel) {
			panel.open();
			return;
		}
		const current = ++visit;
		runTask(
			"issue-drawer",
			import("./issue-panel.js").then(({ createIssuePanel }) => {
				if (current !== visit || !root.isConnected) return;
				panel = createIssuePanel(root, () => contextProvider?.());
				panel.open();
			})
		);
	});
	document.addEventListener("keydown", (event) => {
		if (event.key === "Escape") dismiss();
	});
	document.addEventListener("toolhub:route-render-start", reset);
	onCacheReset((kind) => {
		if (kind === "session") reset();
	});
	syncIssueReportTrigger();
}

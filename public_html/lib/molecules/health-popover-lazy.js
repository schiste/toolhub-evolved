// SPDX-License-Identifier: GPL-3.0-or-later
import { t } from "../core/i18n.js";
import { reportFailure } from "../core/failures.js";
import { attachEvolvedSummaries, SUMMARY_VIEW_FULL } from "../core/signals.js";
import { hasHealthPopoverDetail, healthScorePanel, readToolSummary } from "./tool-health-summary.js";

/**
 * Request a score breakdown only when someone opens its disclosure. The full
 * summary also carries maintainer evidence, which closed cards never display.
 * @param {HTMLDetailsElement} disclosure
 */
export async function hydrateHealthPopovers(disclosure) {
	const panel = disclosure.querySelector('[data-health-panel="pending"]');
	const owner = panel?.closest("[data-tool]");
	const name = owner instanceof HTMLElement ? owner.dataset.tool : "";
	if (!panel || !name) return 0;
	/** @type {{ name: string, evolvedSummary?: Tool["evolvedSummary"] }} */
	const carrier = { name };
	if (panel.hasAttribute("aria-busy")) return 0;
	const message = panel.querySelector(".health-popover__empty");
	if (message) message.textContent = t("toolHealth.loadingBreakdown", "Loading the breakdown…");
	panel.setAttribute("aria-busy", "true");
	try {
		await attachEvolvedSummaries([carrier], { view: SUMMARY_VIEW_FULL, waitForFresh: true });
		const summary = readToolSummary(carrier.evolvedSummary);
		// A missing response leaves the marker in place for the next open. An
		// intervening route render or another completion can detach the old panel.
		if (!hasHealthPopoverDetail(summary) || !panel.isConnected) return 0;
		const parsed = document.createElement("template");
		parsed.innerHTML = healthScorePanel(summary);
		const next = parsed.content.firstElementChild;
		if (!next) return 0;
		panel.replaceWith(next);
		return 1;
	} finally {
		panel.removeAttribute("aria-busy");
		if (message?.isConnected) {
			message.textContent = t("toolHealth.breakdownUnavailable", "Breakdown unavailable. Reopen to retry.");
		}
	}
}

let started = false;

export function initLazyHealthPopovers() {
	if (started || typeof document === "undefined") return;
	started = true;
	// Native toggle covers pointer and keyboard activation. It does not bubble,
	// so one capture listener serves existing and future routes.
	document.addEventListener(
		"toggle",
		({ target }) => {
			if (!(target instanceof HTMLDetailsElement) || !target.open || !target.matches(".health-popover--score")) {
				return;
			}
			hydrateHealthPopovers(target).catch(() => reportFailure("health-popover"));
		},
		true
	);
}

// SPDX-License-Identifier: GPL-3.0-or-later
import { hasPendingActions, runTask } from "./failures.js";
/* A data-refresh event repaints the route by re-running render(), which
   re-issues everything that route fetches — and those fetches can emit refresh
   events of their own. That is a feedback loop with nothing damping it: one
   such loop re-requested /v1/me/tools/ about 1.5 times a second until the
   webservice had no worker left for anything else.

   The emitters are meant to be self-limiting (they only fire when data actually
   changed), but that is a property every future emitter has to preserve, and it
   is not checkable from here. So bound it: a refresh repaint is cosmetic — the
   route already rendered with real data — and dropping some costs nothing.
   Navigating resets the budget, because that is a fresh route with fresh work. */
const MAX_REFRESH_RENDERS_PER_ROUTE = 4;

/** @param {() => Promise<void>} render */
export function createRefreshScheduler(render) {
	/** @type {{kind:"idle"|"deferred"}|{kind:"scheduled",timer: ReturnType<typeof setTimeout>}} */
	let refresh = { kind: "idle" };
	let rendersInFlight = 0;
	let used = 0;

	function resetRefreshRenderBudget() {
		used = 0;
		if (refresh.kind === "scheduled") clearTimeout(refresh.timer);
		refresh = { kind: "idle" };
	}
	function scheduleApiRefreshRender() {
		if (used >= MAX_REFRESH_RENDERS_PER_ROUTE) return;
		if (rendersInFlight > 0) {
			refresh = { kind: "deferred" };
			return;
		}
		if (refresh.kind === "scheduled") clearTimeout(refresh.timer);
		const timer = setTimeout(() => {
			refresh = { kind: "idle" };
			// A cosmetic repaint must never replace a submitting form.
			if (hasPendingActions()) return;
			used += 1;
			runTask("refresh-render", runRender());
		}, 150);
		refresh = { kind: "scheduled", timer };
	}

	async function runRender() {
		if (refresh.kind === "scheduled") {
			clearTimeout(refresh.timer);
			refresh = { kind: "deferred" };
		}
		rendersInFlight += 1;
		try {
			await render();
		} finally {
			rendersInFlight -= 1;
			if (rendersInFlight === 0 && refresh.kind === "deferred") scheduleApiRefreshRender();
		}
	}
	return { runRender, resetRefreshRenderBudget, scheduleApiRefreshRender };
}

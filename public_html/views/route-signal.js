// SPDX-License-Identifier: GPL-3.0-or-later
/** @type {AbortSignal | undefined} */
let current;

// Dispatch captures the signal before lazy loading. A committed mount can
// subscribe synchronously, including while its DOM stays visible on exit.
export function routeSignal() {
	if (current && !current.aborted) return current;
	const controller = new AbortController();
	document.addEventListener("toolhub:route-render-start", () => controller.abort(), { once: true });
	current = controller.signal;
	return current;
}

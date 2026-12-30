// SPDX-License-Identifier: GPL-3.0-or-later
/** Emit a static operation label only. Never include request data or error text.
 * @param {string} operation
 * @param {boolean} [visible]
 */
export function reportFailure(operation, visible = false) {
	if (typeof window !== "undefined") {
		window.dispatchEvent(new CustomEvent("toolhub:operation-failed", { detail: { operation, visible } }));
	}
}

/** @param {string} operation @param {Promise<unknown>} task @param {boolean} [visible] */
export function runTask(operation, task, visible = true) {
	task.catch(() => reportFailure(operation, visible));
}

/**
 * @template {unknown[]} Args
 * @param {string} operation
 * @param {(...args: Args)=>Promise<unknown>} handler
 * @returns {(...args: Args)=>void}
 */
export function actionHandler(operation, handler) {
	return (...args) => runTask(operation, handler(...args));
}

/** @type {Set<object|string>} */
const pendingActions = new Set();

/** Avoid cosmetic remounts while an editor owns a write. */
export function hasPendingActions() {
	return pendingActions.size > 0;
}

/**
 * Reserve a resource synchronously, including before the first file read.
 * @template {unknown[]} Args
 * @param {string} operation
 * @param {(...args: Args)=>Promise<unknown>} handler
 * @param {object|string} [resource]
 * @returns {(...args: Args)=>void}
 */
export function exclusiveAction(operation, handler, resource = handler) {
	return (...args) => {
		if (pendingActions.has(resource)) {
			const event = args[0];
			if (event instanceof Event) event.preventDefault();
			return;
		}
		pendingActions.add(resource);
		async function run() {
			try {
				await handler(...args);
			} finally {
				pendingActions.delete(resource);
			}
		}
		runTask(operation, run());
	};
}

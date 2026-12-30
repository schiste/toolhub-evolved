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

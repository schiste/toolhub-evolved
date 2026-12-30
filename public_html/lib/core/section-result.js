// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A missing response or rejected request is a failure even when its reason
 * is falsy. A successful empty collection still belongs to the ready state.
 * @template T
 * @param {() => Promise<T | null>} read
 * @returns {Promise<{status:"ready", data:T} | {status:"failed"}>}
 */
export async function sectionResult(read) {
	try {
		const data = await read();
		return data === null ? { status: "failed" } : { status: "ready", data };
	} catch {
		return { status: "failed" };
	}
}

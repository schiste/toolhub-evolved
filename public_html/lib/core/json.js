// SPDX-License-Identifier: GPL-3.0-or-later
/** Keep syntax errors intact. Each caller owns its schema and fallback.
 * @param {string} text
 * @returns {unknown}
 */
export function parseJson(text) {
	return JSON.parse(text);
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
export function isJsonRecord(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** @param {unknown} value @returns {value is unknown[]} */
export function isJsonArray(value) {
	return Array.isArray(value);
}

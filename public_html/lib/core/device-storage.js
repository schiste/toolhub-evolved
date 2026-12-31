// SPDX-License-Identifier: GPL-3.0-or-later
/** Persist a scalar preference or a versioned cache. The caller handles quota errors.
 * @param {string} key @param {string} value */
export function saveDeviceValue(key, value) {
	localStorage.setItem(key, value);
}

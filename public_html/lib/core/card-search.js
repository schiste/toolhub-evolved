// SPDX-License-Identifier: GPL-3.0-or-later
// Keep the shared projection independent of the lazy search route.
/** @param {URLSearchParams | Record<string, string>} [filters] */
export function cardSearchParams(filters) {
	const api = new URLSearchParams(filters);
	api.set("include_facets", "false");
	api.set("view", "card");
	return api;
}

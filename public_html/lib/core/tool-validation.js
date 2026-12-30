// SPDX-License-Identifier: GPL-3.0-or-later
// Keep Toolinfo schema wildcard and domain matching identical across surfaces.
const WIKI_PATTERN =
	/^(\*|(.*)?\.?(mediawiki|wikibooks|wikidata|wikimedia|wikinews|wikipedia|wikiquote|wikisource|wiktionary|wikiversity|wikivoyage)\.org)$/i;
/** @param {string} target */
export function isOfficialWikiTarget(target) {
	return WIKI_PATTERN.test(target);
}
/** @param {string} target */
export function exceedsWikiLimit(target) {
	return target.length > 255;
}

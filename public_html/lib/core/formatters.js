// SPDX-License-Identifier: GPL-3.0-or-later
/** Build one set per application locale, independent of the host locale.
 * @param {string} locale
 */
export function createFormatters(locale) {
	return {
		number: new Intl.NumberFormat(locale),
		relative: new Intl.RelativeTimeFormat(locale, { numeric: "auto" }),
		dateTime: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }),
		date: new Intl.DateTimeFormat(locale, { dateStyle: "long" }),
		snapshot: new Intl.DateTimeFormat(locale, { dateStyle: "long", timeStyle: "short" }),
		release: new Intl.DateTimeFormat(locale, { dateStyle: "medium" }),
		monthDay: new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }),
		edition: new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: "UTC" }),
		titles: new Intl.Collator(locale, { sensitivity: "base", numeric: true })
	};
}

// Graph filters historically follow browser collation, with lexical digits.
export const facetLabels = new Intl.Collator(undefined, { sensitivity: "base" });

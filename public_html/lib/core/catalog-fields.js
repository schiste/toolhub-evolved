// SPDX-License-Identifier: GPL-3.0-or-later
/** Preserve view-specific messages and humanize unknown catalog fields.
 * @param {Record<string, () => string>} labels
 * @param {string} field
 */
export function catalogFieldLabel(labels, field) {
	const label = Object.hasOwn(labels, field) ? labels[field] : undefined;
	return label ? label() : field.replaceAll(/[_-]+/g, " ").replace(/^./, (letter) => letter.toUpperCase());
}

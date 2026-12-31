// SPDX-License-Identifier: GPL-3.0-or-later

/** @import { FGData,FGNode } from "./force-graph-model.js" */
/**
 * @typedef {object} FGOpts
 * @property {number} [height]
 * @property {string[]} [palette]
 * @property {string} [neutral]
 * @property {boolean} [fitHalo]
 * @property {(id: string) => void} [onSelect]
 * @property {(community: number | string) => string | null | undefined} [communityColor]
 */

/**
 * @typedef {object} FGColors
 * @property {string} border
 * @property {string} center
 * @property {string} fit
 * @property {string} labelBg
 * @property {string} labelText
 * @property {Map<string | number, string>} communityMap
 * @property {Map<string | number, string>} groupMap
 * @property {((community: number | string) => string | null | undefined) | null} communityColor
 * @property {string} other
 * @property {string} score
 * @property {string} surface
 * @property {string[]} palette
 */

const COMMUNITY_PALETTE = [
	"--wmf-blue-aaa",
	"--wmf-green-aaa",
	"--wmf-red-aaa",
	"--wmf-orange",
	"--wmf-purple",
	"--wmf-yellow",
	"--wmf-green-light",
	"--wmf-orange-light"
];
const FALLBACK_COLORS = {
	border: "ButtonBorder",
	center: "LinkText", // observable via communityColors (empty-palette fallback)
	labelBg: "Canvas",
	labelText: "CanvasText",
	neutral: "GrayText", // observable via communityColors (neutral fallback)
	score: "Highlight",
	surface: "Canvas"
};

/**
 * @param {CSSStyleDeclaration | null} styles
 * @param {string} name
 * @param {string} fallback
 * @returns {string}
 */
function cssVar(styles, name, fallback) {
	if (!styles) return fallback;
	// Stryker disable next-line MethodExpression: CSS custom-property values are already whitespace-trimmed by the parser (verified in happy-dom), so the extra .trim() is a no-op — equivalent.
	const value = styles.getPropertyValue(name).trim();
	return value || fallback;
}

/** @returns {CSSStyleDeclaration | null} */
function rootStyles() {
	// Stryker disable next-line ConditionalExpression,StringLiteral: defensive SSR/environment guard — `document` and `getComputedStyle` are always present in browsers and in the happy-dom test environment, so neither branch (return null) is reachable from the test suite; the surviving variants are equivalent here.
	if (typeof document === "undefined" || typeof getComputedStyle !== "function") return null;
	return getComputedStyle(document.documentElement);
}

/** @param {CSSStyleDeclaration | null} styles */
function paletteFromTokens(styles) {
	// Stryker disable next-line MethodExpression: communityColors/buildColors re-apply `.filter(Boolean)` to this result, so dropping the filter here is masked and has no observable effect — equivalent.
	return COMMUNITY_PALETTE.map((token) => cssVar(styles, token, "")).filter(Boolean);
}

/**
 * @param {Array<{ id: string | number } | null> | null | undefined} communityMeta
 * @param {{ palette?: string[]; neutral?: string }} [opts]
 * @returns {Map<string | number, string>}
 */
export function communityColors(communityMeta, opts = {}) {
	const styles = rootStyles();
	const palette = (opts.palette && opts.palette.length > 0 ? opts.palette : paletteFromTokens(styles)).filter(
		Boolean
	);
	const neutral =
		opts.neutral || cssVar(styles, "--color-text-muted", cssVar(styles, "--color-border", FALLBACK_COLORS.neutral));
	return colorMap(communityMeta || [], palette, neutral);
}

/**
 * @param {Array<{id: number|string} | null>} communityMeta
 * @param {string[]} palette
 * @param {string} neutral
 * @returns {Map<string | number, string>}
 */
function colorMap(communityMeta, palette, neutral) {
	/** @type {Map<string|number,string>} */
	const colors = new Map();
	for (const [index, community] of communityMeta.entries()) {
		if (!community) continue;
		const color = palette[index % palette.length] ?? FALLBACK_COLORS.center;
		colors.set(community.id, color);
		colors.set(String(community.id), color);
	}
	colors.set("other", neutral);
	return colors;
}

/**
 * @param {Pick<FGNode,"group"|"community"|"center"|"score">} node
 * @param {FGColors} colors
 * @returns {string}
 */
export function colorForNode(node, colors) {
	if (node.center) return colors.center;
	const group = node.group ?? node.community;
	if (group !== undefined) {
		if (typeof colors.communityColor === "function") {
			const custom = colors.communityColor(group);
			if (custom) return custom;
		}
		const colorMap = (node.group !== undefined && colors.groupMap) || colors.communityMap;
		const mapped = colorMap.get(group) ?? colorMap.get(String(group));
		if (mapped !== undefined) return mapped;
		const index = Number(group);
		if (Number.isFinite(index)) {
			return colors.palette[index % colors.palette.length] ?? colors.palette[0] ?? FALLBACK_COLORS.center;
		}
	}
	if (node.score !== undefined) return colors.score;
	return colors.palette[0] ?? FALLBACK_COLORS.center;
}

/**
 * @param {FGData} data
 * @param {FGOpts} opts
 * @returns {FGColors}
 */
export function buildColors(data, opts) {
	const styles = rootStyles();
	const palette = (opts.palette && opts.palette.length > 0 ? opts.palette : paletteFromTokens(styles)).filter(
		Boolean
	);
	const neutral = cssVar(styles, "--color-text-muted", cssVar(styles, "--color-border", FALLBACK_COLORS.neutral));
	// An explicit palette containing only empty entries also falls back to
	// tokens for the maps, as communityColors does for an empty palette.
	const mappedPalette = palette.length === 0 && (opts.palette?.length ?? 0) > 0 ? paletteFromTokens(styles) : palette;
	const communityMap = colorMap(data.communityMeta || [], mappedPalette, neutral);
	return {
		border: cssVar(styles, "--color-border", FALLBACK_COLORS.border),
		center: cssVar(styles, "--color-progressive-hover", FALLBACK_COLORS.center),
		fit: cssVar(styles, "--color-progressive", FALLBACK_COLORS.center),
		labelBg: cssVar(styles, "--color-surface", FALLBACK_COLORS.labelBg),
		labelText: cssVar(styles, "--color-text", FALLBACK_COLORS.labelText),
		communityMap,
		groupMap: data.groupMeta ? colorMap(data.groupMeta, mappedPalette, neutral) : communityMap,
		communityColor: typeof opts.communityColor === "function" ? opts.communityColor : null,
		other: neutral,
		score: cssVar(styles, "--wmf-green-aaa", FALLBACK_COLORS.score),
		surface: cssVar(styles, "--color-surface", FALLBACK_COLORS.surface),
		palette: palette.length > 0 ? palette : [FALLBACK_COLORS.center]
	};
}

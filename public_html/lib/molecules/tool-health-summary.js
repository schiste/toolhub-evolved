// SPDX-License-Identifier: GPL-3.0-or-later
import { isJsonRecord, isJsonArray } from "../core/json.js";
import { readRelationshipPeople } from "../core/tool-records.js";
import { esc } from "../core/dom.js";
import { t } from "../core/i18n.js";
import { icon } from "../atoms/icon.js";

/**
 * @typedef {Record<string,unknown>} Dimension
 * @typedef {{dimensions?:Dimension[], repository?:Record<string,unknown>, technologies?:Record<string,unknown>[]}} SourceHealth
 * @typedef {{score?:unknown,grade?:unknown,dimensions?:Dimension[],calculation?:Record<string,unknown>,sourceHealth?:SourceHealth}} Health
 * @typedef {{health?:Health,maintainerDimension?:Dimension,maintainer?:{bestConfidence?:unknown,healthCounts?:Record<string,unknown>,people:RelationshipPerson[]}}} ToolSummary
 */

/** @param {unknown} value */
function rows(value) {
	return isJsonArray(value) ? value.filter(isJsonRecord) : undefined;
}

/**
 * Project only the fields used for display. Keep the cached wire payload
 * unchanged, including the distinction between absent and empty dimensions.
 * @param {unknown} raw
 * @returns {ToolSummary}
 */
export function readToolSummary(raw) {
	if (!isJsonRecord(raw)) return {};
	const health = isJsonRecord(raw.health) ? raw.health : undefined;
	const source = isJsonRecord(health?.sourceHealth) ? health.sourceHealth : undefined;
	const maintainer = isJsonRecord(raw.maintainer) ? raw.maintainer : undefined;
	return {
		health: health && {
			score: health.score,
			grade: health.grade,
			dimensions: rows(health.dimensions),
			calculation: isJsonRecord(health.calculation) ? health.calculation : undefined,
			sourceHealth: source && {
				dimensions: rows(source.dimensions),
				repository: isJsonRecord(source.repository) ? source.repository : undefined,
				technologies: rows(source.technologies)
			}
		},
		maintainerDimension: isJsonRecord(raw.maintainerDimension) ? raw.maintainerDimension : undefined,
		maintainer: maintainer && {
			bestConfidence: maintainer.bestConfidence,
			healthCounts: isJsonRecord(maintainer.healthCounts) ? maintainer.healthCounts : undefined,
			people: readRelationshipPeople(maintainer.people)
		}
	};
}

/** @param {unknown} value */
function num(value) {
	const n = Number(value);
	return Number.isFinite(n) ? n : null;
}

/** @param {unknown} value */
function gradeLabel(value) {
	const grade = String(value || "");
	if (grade === "strong") return t("toolHealth.gradeStrong", "Legendary");
	if (grade === "good") return t("toolHealth.gradeGood", "Great");
	if (grade === "needs-attention") return t("toolHealth.gradeAttention", "Needs attention");
	if (grade === "unknown") return t("toolHealth.gradeUnknown", "Unknown");
	return t("toolHealth.gradeRisk", "Needs attention");
}

/** @param {unknown} value */
function shortGradeLabel(value) {
	const grade = String(value || "");
	if (grade === "strong") return t("toolHealth.gradeStrongShort", "Legendary");
	if (grade === "good") return t("toolHealth.gradeGoodShort", "Great");
	if (grade === "needs-attention") return t("toolHealth.gradeWatchShort", "Needs attention");
	if (grade === "unknown") return t("toolHealth.gradeUnknownShort", "Unknown");
	return t("toolHealth.gradeRiskShort", "Needs attention");
}

/** @param {unknown} grade */
function toneForGrade(grade) {
	const value = String(grade || "");
	if (value === "strong") return "legendary";
	if (value === "good") return "good";
	if (value === "needs-attention") return "watch";
	if (value === "unknown") return "unknown";
	return "risk";
}

/** @param {unknown} status */
function maintainerLabel(status) {
	const value = String(status || "unknown");
	if (value === "maintained") return t("toolHealth.maintained", "Maintained");
	if (value === "active-maintainer") return t("toolHealth.activeMaintainer", "Active maintainer");
	if (value === "verified-maintainer") return t("toolHealth.verifiedMaintainer", "Verified maintainer");
	if (value === "maintainer-stale") return t("toolHealth.maintainerStale", "Maintainer stale");
	return t("toolHealth.maintainerUnknown", "Maintainer unknown");
}

/** @param {unknown} status */
function shortMaintainerLabel(status) {
	const value = String(status || "unknown");
	if (value === "maintained") return t("toolHealth.maintainedShort", "Maintained");
	if (value === "active-maintainer") return t("toolHealth.activeMaintainerShort", "Active");
	if (value === "verified-maintainer") return t("toolHealth.verifiedMaintainerShort", "Verified");
	if (value === "maintainer-stale") return t("toolHealth.maintainerStaleShort", "Stale");
	return t("toolHealth.maintainerUnknownShort", "Unknown");
}

/** @param {unknown} value */
function scoreText(value) {
	const score = num(value);
	return score === null ? "—" : String(Math.round(score));
}

/** @param {unknown} value */
function fixedText(value) {
	const n = num(value);
	if (n === null) return "0";
	return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/\.?0+$/, "");
}

/** @param {unknown} value */
function percentText(value) {
	const n = num(value);
	return n === null ? "—" : `${Math.round(n * 100)}%`;
}

/** @param {Dimension} dimension */
function dimensionRow(dimension) {
	const score = scoreText(dimension?.score);
	const weight = num(dimension?.weight);
	const confidence = num(dimension?.confidence);
	const meta = [
		t("toolHealth.scoreValue", "score $1", score),
		weight === null ? "" : t("toolHealth.weightValue", "weight $1", String(weight)),
		confidence === null ? "" : t("toolHealth.confidenceValue", "confidence $1", `${Math.round(confidence * 100)}%`)
	]
		.filter(Boolean)
		.join(" · ");
	return `<li class="health-popover__row">
		<strong>${esc(dimension?.label || dimension?.key || "")}</strong>
		<span>${esc(meta)}</span>
		${dimension?.status ? `<span>${esc(String(dimension.status))}</span>` : ""}
		${dimension?.summary ? `<em>${esc(String(dimension.summary))}</em>` : ""}
	</li>`;
}

/**
 * @param {Health} health
 * @returns {Dimension[]}
 */
function includedDimensions(health) {
	const dimensions = Array.isArray(health?.dimensions) ? health.dimensions : [];
	return dimensions.filter(
		(item) => item?.includedInScore && num(item?.score) !== null && num(item?.weight) !== null
	);
}

/** @param {Health} health */
function includedWeight(health) {
	const calcWeight = num(health?.calculation?.includedWeight);
	if (calcWeight !== null) return calcWeight;
	return includedDimensions(health).reduce((total, item) => total + (num(item?.weight) || 0), 0);
}

/** @param {Health} health */
function weightedSum(health) {
	return includedDimensions(health).reduce(
		(total, item) => total + (num(item?.score) || 0) * (num(item?.weight) || 0),
		0
	);
}

/** @param {Health} health */
function rawScore(health) {
	const weight = includedWeight(health);
	return weight > 0 ? weightedSum(health) / weight : null;
}

/** @param {ToolSummary} summary */
function dimensionsList(summary) {
	const dimensions = Array.isArray(summary?.health?.dimensions) ? summary.health.dimensions : [];
	if (dimensions.length === 0) {
		return `<p class="health-popover__empty">${t("toolHealth.noDimensions", "No local dimensions are available yet.")}</p>`;
	}
	return `<ul class="health-popover__rows" role="list">${dimensions.map((item) => dimensionRow(item)).join("")}</ul>`;
}

/** @param {ToolSummary} summary */
function calculationText(summary) {
	const calc = summary?.health?.calculation || {};
	const included = num(calc.includedDimensionCount) || 0;
	const total = num(calc.dimensionCount) || 0;
	const weight = num(calc.includedWeight);
	return t(
		"toolHealth.calculation",
		"Calculation: weighted average across $1 of $2 dimensions; included weight $3.",
		String(included),
		String(total),
		weight === null ? "0" : String(weight)
	);
}

/** @param {ToolSummary} summary */
function scoreArithmeticText(summary) {
	const health = summary?.health || {};
	const sum = weightedSum(health);
	const weight = includedWeight(health);
	const raw = rawScore(health);
	return t(
		"toolHealth.scoreArithmetic",
		"Weighted points $1 divided by total included weight $2 gives $3; rounded score $4.",
		fixedText(sum),
		fixedText(weight),
		raw === null ? "—" : fixedText(raw),
		scoreText(health.score)
	);
}

/** @param {Dimension} dimension */
function dimensionTooltipLine(dimension) {
	const label = String(dimension?.label || dimension?.key || "");
	const score = scoreText(dimension?.score);
	const weight = num(dimension?.weight);
	const confidence = num(dimension?.confidence);
	const parts = [
		t("toolHealth.scoreValue", "score $1", score),
		weight === null ? "" : t("toolHealth.weightValue", "weight $1", String(weight)),
		confidence === null ? "" : t("toolHealth.confidenceValue", "confidence $1", `${Math.round(confidence * 100)}%`),
		dimension?.includedInScore === false ? t("toolHealth.excluded", "excluded") : "",
		dimension?.status ? String(dimension.status) : ""
	].filter(Boolean);
	return `${label}: ${parts.join(" · ")}`;
}

/** @param {ToolSummary} summary */
function healthScoreTooltip(summary) {
	const health = summary?.health || {};
	const score = scoreText(health.score);
	const grade = gradeLabel(health.grade);
	const dimensions = Array.isArray(health.dimensions) ? health.dimensions : [];
	const lines = [
		t("toolHealth.scoreTitle", "Local Evolved health score"),
		t("toolHealth.scoreTooltipSummary", "Health $1 · $2", score, grade)
	];
	// Everything below is derived from the breakdown. While that is still
	// loading, say so rather than reporting zeros and "none available" as if
	// they were the tool's real figures.
	if (!hasHealthPopoverDetail(summary)) {
		lines.push(t("toolHealth.loadingBreakdown", "Loading the breakdown…"));
		return lines.join("\n");
	}
	lines.push(calculationText(summary), scoreArithmeticText(summary));
	if (dimensions.length > 0) {
		lines.push(t("toolHealth.includedDimensions", "Included dimensions:"));
		for (const item of dimensions) lines.push(`- ${dimensionTooltipLine(item)}`);
	} else {
		lines.push(t("toolHealth.noDimensions", "No local dimensions are available yet."));
	}
	return lines.join("\n");
}

/** @param {Dimension} dimension */
function healthDimensionRow(dimension) {
	const score = num(dimension?.score);
	const weight = num(dimension?.weight);
	const included = Boolean(dimension?.includedInScore && score !== null && weight !== null);
	const contribution = score !== null && weight !== null && included ? score * weight : null;
	return `<li class="health-score__row${included ? "" : " health-score__row--excluded"}">
		<div class="health-score__row-head">
			<strong>${esc(dimension?.label || dimension?.key || "")}</strong>
			<span>${esc(dimension?.status ? String(dimension.status) : included ? t("toolHealth.included", "included") : t("toolHealth.excluded", "excluded"))}</span>
		</div>
		<dl class="health-score__metrics">
			<div><dt>${t("toolHealth.metricScore", "Score")}</dt><dd>${esc(scoreText(dimension?.score))}</dd></div>
			<div><dt>${t("toolHealth.metricWeight", "Weight")}</dt><dd>${esc(weight === null ? "—" : fixedText(weight))}</dd></div>
			<div><dt>${t("toolHealth.metricConfidence", "Confidence")}</dt><dd>${esc(percentText(dimension?.confidence))}</dd></div>
			<div><dt>${t("toolHealth.metricWeightedPoints", "Weighted points")}</dt><dd>${esc(contribution === null ? "—" : fixedText(contribution))}</dd></div>
		</dl>
		<p>${esc(
			included
				? t(
						"toolHealth.dimensionEquation",
						"$1 × $2 = $3 weighted points.",
						scoreText(score),
						fixedText(weight),
						fixedText(contribution)
					)
				: t(
						"toolHealth.dimensionExcluded",
						"This dimension is shown for context but is not included in the score."
					)
		)}</p>
		${dimension?.summary ? `<em>${esc(String(dimension.summary))}</em>` : ""}
	</li>`;
}

/** @param {SourceHealth | undefined} sourceHealth */
function sourceHealthBreakdown(sourceHealth) {
	const dimensions = Array.isArray(sourceHealth?.dimensions) ? sourceHealth.dimensions : [];
	if (dimensions.length === 0) return "";
	return `<section class="health-score__section" aria-label="${esc(t("toolHealth.sourceBreakdown", "Source health breakdown"))}">
		<h3>${t("toolHealth.sourceBreakdown", "Source health breakdown")}</h3>
		<p>${t("toolHealth.sourceBreakdownIntro", "These deterministic analyzer dimensions explain the source-health input before it is combined with maintainer status.")}</p>
		<ul class="health-score__rows" role="list">${dimensions.map((item) => healthDimensionRow(item)).join("")}</ul>
	</section>`;
}

/**
 * Whether a summary carries the breakdown the score popover needs.
 *
 * Cards are served a projection without it, because the popover starts
 * collapsed and it is most of the payload. An absent `dimensions` means it has
 * not been fetched yet; an empty array means the tool genuinely has none.
 * @param {ToolSummary} summary
 * @returns {boolean}
 */
export function hasHealthPopoverDetail(summary) {
	return Array.isArray(summary?.health?.dimensions);
}

/** @param {ToolSummary} summary */
function healthScorePanelPending(summary) {
	const health = summary?.health || {};
	const score = scoreText(health.score);
	const grade = gradeLabel(health.grade);
	// Rendered with the same shell as the loaded panel so patching it in place
	// does not move anything around the reader.
	return `<div class="health-popover__panel health-score__panel" data-health-panel="pending">
		<div class="health-popover__head">
			<strong>${t("toolHealth.scoreTitle", "Local Evolved health score")}</strong>
			<span>${t("toolHealth.scoreTooltipSummary", "Health $1 · $2", score, grade)}</span>
		</div>
		<p class="health-popover__empty">${t("toolHealth.loadingBreakdown", "Loading the breakdown…")}</p>
	</div>`;
}

/** @param {ToolSummary} summary */
export function healthScorePanel(summary) {
	if (!hasHealthPopoverDetail(summary)) return healthScorePanelPending(summary);
	const health = summary?.health || {};
	const score = scoreText(health.score);
	const grade = gradeLabel(health.grade);
	const dimensions = Array.isArray(health.dimensions) ? health.dimensions : [];
	const weight = includedWeight(health);
	const sum = weightedSum(health);
	const raw = rawScore(health);
	return `<div class="health-popover__panel health-score__panel">
		<div class="health-popover__head">
			<strong>${t("toolHealth.scoreTitle", "Local Evolved health score")}</strong>
			<span>${t("toolHealth.scoreTooltipSummary", "Health $1 · $2", score, grade)}</span>
		</div>
		<p class="health-score__formula">${esc(calculationText(summary))}</p>
		<p class="health-score__equation">${esc(
			t(
				"toolHealth.scoreEquation",
				"$1 weighted points ÷ $2 total weight = $3; rounded to $4.",
				fixedText(sum),
				fixedText(weight),
				raw === null ? "—" : fixedText(raw),
				score
			)
		)}</p>
		${
			dimensions.length > 0
				? `<ul class="health-score__rows" role="list">${dimensions.map((item) => healthDimensionRow(item)).join("")}</ul>`
				: `<p class="health-popover__empty">${t("toolHealth.noDimensions", "No local dimensions are available yet.")}</p>`
		}
		${sourceHealthBreakdown(health.sourceHealth)}
		<p class="health-score__learn"><a href="/health-score">${t("toolHealth.learnMore", "How the health score system works")}</a></p>
	</div>`;
}

/**
 * @param {ToolSummary} summary
 * @param {{ compact?: boolean }} [opts]
 */
export function healthScoreChip(summary, opts = {}) {
	if (!summary?.health) return "";
	const score = scoreText(summary.health.score);
	const grade = opts.compact ? shortGradeLabel(summary.health.grade) : gradeLabel(summary.health.grade);
	const fullGrade = gradeLabel(summary.health.grade);
	const tone = toneForGrade(summary.health.grade);
	const tooltip = healthScoreTooltip(summary);
	const compactClass = opts.compact ? " health-popover--compact" : "";
	const chipClass = opts.compact ? " health-score--compact" : "";
	const visibleScore = opts.compact ? esc(score) : t("toolHealth.healthScore", "Health $1", score);
	return `<details class="health-popover health-popover--score${compactClass}">
		<summary class="status health-score health-score--${esc(tone)}${chipClass}" title="${esc(tooltip)}" aria-label="${esc(t("toolHealth.openScoreSignals", "Health $1 · $2; open calculation details", score, fullGrade))}">
			${icon("analyze")} <span>${visibleScore}</span><span class="health-score__grade">${esc(grade)}</span>
		</summary>
		${healthScorePanel(summary)}
	</details>`;
}

/**
 * @param {ToolSummary} summary
 * @param {{ compact?: boolean, short?: boolean }} [opts]
 */
export function maintainerDisclosure(summary, opts = {}) {
	if (!summary?.maintainerDimension && !summary?.maintainer) return "";
	const dimension = summary?.maintainerDimension || {};
	const status = String(dimension.status || "unknown");
	const tone =
		status === "maintained" || status === "active-maintainer"
			? "good"
			: status.includes("stale")
				? "risk"
				: "watch";
	const counts = summary?.maintainer?.healthCounts || {};
	const confidence =
		num(dimension.bestConfidence ?? summary?.maintainer?.bestConfidence) ??
		Math.round((num(dimension.confidence) || 0) * 100);
	const label = maintainerLabel(status);
	const visibleLabel = opts.short ? shortMaintainerLabel(status) : label;
	const compact = opts.compact ? " health-popover--compact" : "";
	const chipClass = opts.compact ? " health-chip--compact" : "";
	return `<details class="health-popover${compact}">
		<summary class="status health-chip health-chip--${esc(tone)}${chipClass}" title="${esc(label)}" aria-label="${esc(t("toolHealth.openMaintainerSignals", "$1; open calculation signals", label))}">
			${icon("group")} <span class="health-chip__label">${esc(visibleLabel)}</span>
		</summary>
		<div class="health-popover__panel">
			<div class="health-popover__head">
				<strong>${esc(label)}</strong>
				<span>${t("toolHealth.confidenceValue", "confidence $1", `${Math.round(confidence)}%`)}</span>
			</div>
			<dl class="health-popover__facts">
				<div><dt>${t("toolHealth.maintainers", "Maintainers")}</dt><dd>${esc(String(counts.maintainers ?? 0))}</dd></div>
				<div><dt>${t("toolHealth.verified", "Verified")}</dt><dd>${esc(String(counts.verifiedPeople ?? 0))}</dd></div>
				<div><dt>${t("toolHealth.active", "Active")}</dt><dd>${esc(String(counts.activePeople ?? 0))}</dd></div>
			</dl>
			${dimensionsList(summary)}
			<p class="health-popover__formula">${esc(calculationText(summary))}</p>
		</div>
	</details>`;
}

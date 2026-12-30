// SPDX-License-Identifier: GPL-3.0-or-later
import { readStatistics } from "../lib/core/reports.js";
import { isJsonArray, isJsonRecord } from "../lib/core/json.js";
import { esc } from "../lib/core/dom.js";
import { mountJsonReport } from "../lib/organisms/json-report.js";
import { t } from "../lib/core/i18n.js";
import { formatCount as count, formatDateTime } from "../lib/core/util.js";
import { button } from "../lib/atoms/button.js";
import { loadingRegion, skeletonBlock, skeletonLine } from "../lib/molecules/skeleton.js";

export const STYLESHEET = "/styles/statistics.css";

/** @param {unknown} value */
const dateLabel = (value) => formatDateTime(value, t("statistics.dateUnavailable", "Date unavailable"));

/** @param {string} value */
function humanize(value) {
	return value
		.replaceAll(/([a-z])([A-Z])/g, "$1 $2")
		.replaceAll(/[_-]+/g, " ")
		.replace(/^./, (letter) => letter.toUpperCase());
}

/** @param {{ count?: number, missingCount?: number, percent?: number }} metric */
function coverageMetric(metric) {
	const percent = Math.max(0, Math.min(100, Number(metric.percent) || 0));
	return `<div class="statistics-coverage">
		<div class="statistics-coverage__value"><strong>${esc(`${count(metric.count)} / ${count((metric.count || 0) + (metric.missingCount || 0))}`)}</strong><span>${esc(`${percent}%`)}</span></div>
		<meter min="0" max="100" value="${esc(String(percent))}">${esc(`${percent}%`)}</meter>
	</div>`;
}

/** @param {string} title @param {string} description @param {{ count?: number, missingCount?: number, percent?: number }} metric */
function qualityRow(title, description, metric) {
	return `<div class="statistics-quality__row">
		<div><h3>${esc(title)}</h3><p>${esc(description)}</p></div>
		${coverageMetric(metric)}
	</div>`;
}

// Toolhub opened in 2021, and the created-by-year chart shows it as a spike
// three times the neighboring years -- not because that many tools were
// written, but because launching imported a catalog that already existed. A
// reader has no way to tell those apart from the bar alone. The note is keyed
// by row rather than drawn at a fixed position, so a chart that has no 2021
// row simply does not carry it: last-updated dates only start in 2022.
const TOOLHUB_LAUNCH_YEAR = "2021";

/** Standard annotation glyph; the meaning is carried by the note, not the mark. */
const NOTE_MARK = "\u24D8";

/** Rows a time histogram should annotate, as row key to note text. */
function launchNote() {
	return { [TOOLHUB_LAUNCH_YEAR]: t("statistics.launchNote", "Toolhub launched") };
}

/**
 * A marker on one histogram row, explaining the shape of the bar next to it.
 *
 * The explanation used to be a `title`, which cannot satisfy what an annotation
 * mark promises: it needs a second of motionless hover, ignores clicks, never
 * appears on touch at all, and sits on an element no keyboard can reach. The
 * mark is a real button instead, so pointing, tapping and tabbing all open the
 * same bubble -- `:focus-within` rather than `:focus-visible`, because a click
 * must count and only the latter filters mouse focus out.
 *
 * The button's accessible name is the note itself, so a screen reader gets the
 * explanation on focus without an `aria-describedby` id that would have to be
 * unique across two charts on one page. That makes the visible bubble a second
 * copy of text already announced, hence `aria-hidden`.
 *
 * @param {string} note
 */
function histogramNote(note) {
	return `<span class="statistics-histogram__note">
		<button type="button" class="statistics-histogram__note-mark"><span aria-hidden="true">${esc(NOTE_MARK)}</span><span class="visually-hidden">${esc(note)}</span></button>
		<span class="statistics-histogram__note-bubble" role="tooltip" aria-hidden="true">${esc(note)}</span>
	</span>`;
}

/**
 * @param {string} title @param {string} intro
 * @param {unknown} rows
 * @param {Record<string, string>} [notes] hover text keyed by row key
 */
function histogram(title, intro, rows, notes = {}) {
	const values = isJsonArray(rows) ? rows.filter((row) => isJsonRecord(row)) : [];
	const maximum = Math.max(1, ...values.map((row) => Number(row.count) || 0));
	return `<figure class="statistics-histogram">
		<figcaption><h3>${esc(title)}</h3><p>${esc(intro)}</p></figcaption>
		<ol>${values
			.map((row) => {
				const note = notes[String(row.key ?? "")];
				return `<li>
					<div><span>${esc(row.label || humanize(String(row.key || "")))}${note ? histogramNote(note) : ""}</span><strong>${esc(count(row.count))}</strong></div>
					<meter min="0" max="${esc(String(maximum))}" value="${esc(String(Number(row.count) || 0))}">${esc(count(row.count))}</meter>
				</li>`;
			})
			.join("")}</ol>
	</figure>`;
}

// Which tools every figure on the page is counted against. `all` is the default
// because the combined reading is the honest one: the catalogue really does
// hold both. The other two exist because the two lanes answer different
// questions -- how well the registered catalogue is documented, and how far the
// wikis have got with tools nobody registered -- and read as one page they hide
// each other behind an average.
/** @param {unknown} value */
function fields(value) {
	return isJsonRecord(value) ? value : {};
}
/** @param {unknown} value */
function metricValues(value) {
	const metric = fields(value);
	return {
		count: Number(metric.count) || 0,
		missingCount: Number(metric.missingCount) || 0,
		percent: Number(metric.percent) || 0
	};
}
const LENS_ALL = "all";
const LENSES = [
	{ key: LENS_ALL, label: () => t("statistics.lensAll", "Everything") },
	{ key: "catalog", label: () => t("statistics.lensCatalog", "Registered tools") },
	{ key: "wiki", label: () => t("statistics.lensWiki", "User scripts and gadgets") }
];

// The lens is part of the address, so a reading can be linked to. It is left
// out of the URL entirely when it is the default: a bare /statistics is the
// canonical address for the combined page, and stamping "?lens=all" on it would
// make two spellings of one page.
const LENS_PARAM = "lens";

/**
 * The lens named by the address bar, when it names one this build can draw.
 *
 * An unknown value is not worth an error: a link from a later build, a typo, or
 * a lens that has since been renamed all fall back to the combined reading,
 * which is true of every catalog rather than wrong about a subset of it.
 *
 * @param {string} [search]
 */
function lensFromLocation(search = globalThis.location.search) {
	const requested = new URLSearchParams(search).get(LENS_PARAM) || "";
	return LENSES.find((entry) => entry.key === requested)?.key ?? LENS_ALL;
}

/**
 * Write the lens actually on screen back to the address bar.
 *
 * `replaceState`, not `pushState`: the reader is re-reading one page under a
 * different light, not moving through the site, and a history entry per radio
 * click would make the back button walk through lenses before it leaves.
 *
 * @param {string} lens
 */
function rememberLens(lens) {
	const url = new URL(location.href);
	if (lens === LENS_ALL) url.searchParams.delete(LENS_PARAM);
	else url.searchParams.set(LENS_PARAM, lens);
	const next = `${url.pathname}${url.search}${url.hash}`;
	if (next === `${location.pathname}${location.search}${location.hash}`) return;
	history.replaceState(history.state, "", next);
}

/**
 * The document to render, and whether the payload can offer a choice at all.
 *
 * A snapshot cached before lenses existed carries no `lenses` key. Falling back
 * to the combined document would then label whole-catalog numbers "wiki", so
 * the control is withheld instead and the page reads exactly as it used to.
 *
 * @param {Record<string,unknown>} data @param {string} lens
 */
function lensDocument(data, lens) {
	const lenses = fields(data.lenses);
	const offered = LENSES.every((entry) => entry.key === LENS_ALL || isJsonRecord(lenses[entry.key]));
	const report = lens === LENS_ALL || !offered ? data : lenses[lens];
	return { report: fields(report), offered, lens: offered ? lens : LENS_ALL };
}

/** @param {string} lens */
function lensControl(lens) {
	return `<fieldset class="statistics-lens">
		<legend>${esc(t("statistics.lensLegend", "Count every figure against"))}</legend>
		<div class="statistics-lens__options">
		${LENSES.map(
			(entry) =>
				`<label><input type="radio" name="statistics-lens" value="${esc(entry.key)}" data-statistics-lens-option${entry.key === lens ? " checked" : ""}> <span>${esc(entry.label())}</span></label>`
		).join("")}
		</div>
	</fieldset>`;
}

/** @param {unknown} values */
function breakdown(values) {
	const rows = Object.entries(fields(values))
		.map(([key, value]) => ({ key, value: Number(value) || 0 }))
		.sort((a, b) => b.value - a.value || a.key.localeCompare(b.key));
	return rows.length > 0
		? `<dl class="statistics-breakdown">${rows
				.map(
					({ key: label, value }) =>
						`<div><dt>${esc(humanize(label))}</dt><dd>${esc(count(value))}</dd></div>`
				)
				.join("")}</dl>`
		: `<p class="empty">${esc(t("statistics.noEvidence", "No evidence has been indexed yet."))}</p>`;
}

/**
 * Render the whole report from one lens's document.
 *
 * Only `generatedAt` is read from the payload itself: it stamps the snapshot,
 * not the subset being shown, and all three lenses were built in the same pass.
 *
 * @param {Record<string,unknown>} data @param {string} [lens]
 */
export function statisticsHTML(data, lens = LENS_ALL) {
	const view = lensDocument(data, lens);
	const report = view.report;
	const catalog = fields(report.catalog);
	const identities = fields(report.identities);
	const relationshipMetrics = fields(report.relationshipMetrics);
	const peopleMetrics = fields(relationshipMetrics.people);
	const rowMetrics = fields(relationshipMetrics.rows);
	const newVerification = fields(fields(relationshipMetrics.newlyVerifiedTools).last24Hours);
	const evidenceFreshness = fields(relationshipMetrics.evidenceFreshness);
	const sources = fields(report.sources);
	const distributions = fields(report.distributions);
	const definitions = fields(report.definitions);
	return `<div class="statistics-report" data-statistics-lens="${esc(view.lens)}">
		<header class="statistics-report__head">
			<div><p class="statistics-report__eyebrow">${esc(t("statistics.eyebrow", "Catalog quality ledger"))}</p>
			<h1>${esc(t("statistics.title", "Statistics"))}</h1>
			<p>${esc(t("statistics.intro", "A transparent view of catalog coverage, identity resolution, and data freshness."))}</p></div>
			<p class="statistics-report__as-of"><span>${esc(t("statistics.generated", "Snapshot generated"))}</span><time datetime="${esc(data.generatedAt || "")}">${esc(dateLabel(data.generatedAt))}</time></p>
		</header>
		${view.offered ? lensControl(view.lens) : ""}

		<dl class="statistics-ledger" aria-label="${esc(t("statistics.catalogOverview", "Catalog overview"))}">
			<div><dt>${esc(t("statistics.totalTools", "Total tools"))}</dt><dd>${esc(count(catalog.totalTools))}</dd></div>
			<div><dt>${esc(t("statistics.verifiedAuthorCoverage", "Verified author coverage"))}</dt><dd>${esc(`${fields(catalog.verifiedAuthors).percent || 0}%`)}</dd></div>
			<div class="statistics-ledger__attention"><dt>${esc(t("statistics.needAuthorVerification", "Need author verification"))}</dt><dd>${esc(count(fields(catalog.verifiedAuthors).missingCount))}</dd></div>
			<div><dt>${esc(t("statistics.unresolvedAttributions", "Unresolved author tools"))}</dt><dd>${esc(count(catalog.unresolvedAuthorTools))}</dd></div>
		</dl>

		<section class="statistics-section" aria-labelledby="statistics-trust-title">
			<div class="statistics-section__head"><div><p>${esc(t("statistics.sectionOne", "01 · Relationships"))}</p><h2 id="statistics-trust-title">${esc(t("statistics.trustTitle", "Who is connected to each tool?"))}</h2></div>
			<p>${esc(t("statistics.trustIntro", "Listed names and verified relationships are counted separately so attribution is never presented as proof."))}</p></div>
			<div class="statistics-quality">
				${qualityRow(t("statistics.listedAuthors", "Listed authors"), (typeof definitions.listedAuthor === "string" && definitions.listedAuthor) || "Canonical records containing author metadata.", metricValues(catalog.listedAuthors))}
				${qualityRow(t("statistics.verifiedAuthors", "Verified authors"), (typeof definitions.verifiedAuthor === "string" && definitions.verifiedAuthor) || "Current author relationships backed by stable evidence.", metricValues(catalog.verifiedAuthors))}
				${qualityRow(t("statistics.verifiedMaintainers", "Verified maintainers"), (typeof definitions.verifiedMaintainer === "string" && definitions.verifiedMaintainer) || "Current maintenance relationships backed by access evidence.", metricValues(catalog.verifiedMaintainers))}
			</div>
			<dl class="statistics-ledger statistics-ledger--compact" aria-label="${esc(t("statistics.relationshipMetricOverview", "Relationship metric overview"))}">
				<div><dt>${esc(t("statistics.verifiedPeople", "People with a verified relationship"))}</dt><dd>${esc(count(peopleMetrics.withAnyVerifiedRelationship))}</dd></div>
				<div><dt>${esc(t("statistics.identityOnlyPeople", "Identity-only people"))}</dt><dd>${esc(count(peopleMetrics.identityOnly))}</dd></div>
				<div><dt>${esc(t("statistics.newlyVerifiedTools24h", "Newly verified tools · 24h"))}</dt><dd>${esc(count(newVerification.all))}</dd></div>
				<div class="statistics-ledger__attention"><dt>${esc(t("statistics.staleRelationships", "Stale relationships"))}</dt><dd>${esc(count(rowMetrics.stale))}</dd></div>
				<div><dt>${esc(t("statistics.relationshipRows", "Relationship rows"))}</dt><dd>${esc(count(rowMetrics.total))}</dd></div>
				<div><dt>${esc(t("statistics.evidenceExpiring", "Evidence expiring within 72h"))}</dt><dd>${esc(count(evidenceFreshness.expiringWithin72Hours))}</dd></div>
			</dl>
			<div class="statistics-columns">
				<div><h3>${esc(t("statistics.authorEvidence", "Author relationship evidence"))}</h3>${breakdown(fields(report.relationships).authors)}</div>
				<div><h3>${esc(t("statistics.maintainerEvidence", "Maintainer relationship evidence"))}</h3>${breakdown(fields(report.relationships).maintainers)}</div>
			</div>
		</section>

		<section class="statistics-section" aria-labelledby="statistics-metadata-title">
			<div class="statistics-section__head"><div><p>${esc(t("statistics.sectionTwo", "02 · Documentation"))}</p><h2 id="statistics-metadata-title">${esc(t("statistics.metadataTitle", "Is the catalog useful at a glance?"))}</h2></div>
			<p>${esc(t("statistics.metadataIntro", "Coverage is measured field by field. A core-complete record has a title, description, tool URL, and listed author."))}</p></div>
			<div class="statistics-metadata">
				<div class="statistics-metadata__lead"><span>${esc(t("statistics.coreComplete", "Core-complete tools"))}</span>${coverageMetric(metricValues(catalog.coreMetadataComplete))}</div>
				${(isJsonArray(report.metadata) ? report.metadata.filter((row) => isJsonRecord(row)) : [])
					.map(
						(metric) =>
							`<div><span>${esc(metric.label || humanize(String(metric.key || "")))}</span>${coverageMetric(metricValues(metric))}</div>`
					)
					.join("")}
			</div>
		</section>

		<section class="statistics-section" aria-labelledby="statistics-time-title">
			<div class="statistics-section__head"><div><p>${esc(t("statistics.sectionThree", "03 · Time"))}</p><h2 id="statistics-time-title">${esc(t("statistics.timeTitle", "When did the catalog change?"))}</h2></div>
			<p>${esc(definitions.dateBasis || t("statistics.timeIntro", "Unavailable canonical dates remain visible instead of disappearing from the chart."))}</p></div>
			<div class="statistics-chart-grid">
				${histogram(t("statistics.createdByYear", "Catalog records created by year"), t("statistics.createdByYearIntro", "Registered tools carry Toolhub creation dates; user scripts and gadgets carry their first revision on the wiki."), distributions.createdByYear, launchNote())}
				${histogram(t("statistics.updateRecency", "Time since last update"), t("statistics.updateRecencyIntro", "How recently each canonical record was modified."), distributions.modifiedRecency)}
			</div>
			${histogram(t("statistics.modifiedByYear", "Catalog records last updated by year"), t("statistics.modifiedByYearIntro", "A historical distribution of each record's latest modification."), distributions.modifiedByYear, launchNote())}
		</section>

		<section class="statistics-section" aria-labelledby="statistics-pipeline-title">
			<div class="statistics-section__head"><div><p>${esc(t("statistics.sectionFour", "04 · Resolution pipeline"))}</p><h2 id="statistics-pipeline-title">${esc(t("statistics.pipelineTitle", "How much evidence can be resolved?"))}</h2></div>
			<p>${esc(t("statistics.pipelineIntro", "Public identities require stable IDs or trusted handles. Display-only labels stay unresolved."))}</p></div>
			<dl class="statistics-ledger statistics-ledger--compact">
				<div><dt>${esc(t("statistics.publishablePeople", "Publishable people"))}</dt><dd>${esc(count(identities.publishablePeople))}</dd></div>
				<div><dt>${esc(t("statistics.stablePeople", "Stable-ID identities"))}</dt><dd>${esc(count(identities.stablePeople))}</dd></div>
				<div><dt>${esc(t("statistics.handlePeople", "Trusted-handle identities"))}</dt><dd>${esc(count(identities.handlePeople))}</dd></div>
				<div class="statistics-ledger__attention"><dt>${esc(t("statistics.unresolvedLabels", "Unresolved labels"))}</dt><dd>${esc(count(identities.unresolvedLabels))}</dd></div>
			</dl>
			<div class="statistics-columns statistics-columns--three">
				<div><h3>${esc(t("statistics.sourceOverview", "Toolinfo sources"))}</h3><p class="statistics-big-number">${esc(count(sources.total))}</p><p>${esc(t("statistics.validFeedCount", "$1 valid feeds · $2 indexed items", count(sources.validFeeds), count(sources.items)))}</p></div>
				<div><h3>${esc(t("statistics.controllerStatus", "Controller verification"))}</h3>${breakdown(sources.statuses)}</div>
				<div><h3>${esc(t("statistics.sourceClassification", "Source classification"))}</h3>${breakdown(sources.classifications)}</div>
			</div>
		</section>

		<section class="statistics-section" aria-labelledby="statistics-types-title">
			<div class="statistics-section__head"><div><p>${esc(t("statistics.sectionFive", "05 · Shape"))}</p><h2 id="statistics-types-title">${esc(t("statistics.typesTitle", "What kinds of tools are cataloged?"))}</h2></div></div>
			${histogram(t("statistics.toolTypes", "Tools by type"), t("statistics.toolTypesIntro", "Canonical Toolhub tool-type metadata, including unspecified records."), distributions.toolTypes)}
		</section>

		<details class="statistics-method">
			<summary>${esc(t("statistics.methodTitle", "How these statistics are calculated"))}</summary>
			<dl>${Object.entries(definitions)
				.map(([key, value]) => `<div><dt>${esc(humanize(key))}</dt><dd>${esc(value)}</dd></div>`)
				.join("")}</dl>
		</details>
	</div>`;
}

// The report opens with a ledger of four figures, then runs as a sequence of
// charted sections. Two stand-in sections are enough to show that shape without
// reserving a whole screen of space the answer may not need.
const SKELETON_LEDGER_CELLS = 4;
const SKELETON_SECTIONS = 2;

function sectionSkeleton() {
	return `<section class="statistics-section">
		<div class="statistics-section__head">
			<div>${skeletonLine("skeleton--w-xs")}${skeletonLine("skeleton-page__title skeleton--w-md")}</div>
			<p>${skeletonLine("skeleton-page__intro skeleton--w-xl")}</p>
		</div>
		${skeletonBlock("statistics-skeleton__chart")}
	</section>`;
}

const loadingHTML = () =>
	loadingRegion({
		label: t("statistics.loading", "Calculating catalog quality"),
		className: "statistics-loading",
		bodyClass: "statistics-report",
		body: `<header class="statistics-report__head">
			<div>
				${skeletonLine("skeleton--w-xs")}
				${skeletonLine("skeleton-page__title skeleton--w-md")}
				${skeletonLine("skeleton-page__intro skeleton--w-xl")}
			</div>
			<p>${skeletonLine("skeleton--w-lg")}</p>
		</header>
		<dl class="statistics-ledger">${`<div><dt>${skeletonLine("skeleton--w-lg")}</dt><dd>${skeletonLine("skeleton--w-sm")}</dd></div>`.repeat(SKELETON_LEDGER_CELLS)}</dl>
		${sectionSkeleton().repeat(SKELETON_SECTIONS)}`
	});

const errorHTML = () =>
	`<div class="statistics-error" role="alert"><h1>${esc(t("statistics.errorTitle", "Statistics are temporarily unavailable"))}</h1><p>${esc(t("statistics.errorBody", "The last quality snapshot could not be loaded."))}</p>${button(t("statistics.retry", "Try again"), { attrs: "data-statistics-retry" })}</div>`;

function mountStatistics() {
	// The loaded document and the chosen lens, held for the lifetime of the
	// view. Switching lens is a re-render of markup already in memory, not a
	// request: all three documents arrived together, so the page never waits
	// and never shows a figure from one lens beside a figure from another.
	/** @type {Record<string,unknown>|null} */
	let payload = null;
	// A shared link decides the opening lens; anything else opens combined.
	let lens = lensFromLocation();
	mountJsonReport({
		name: "statistics",
		readReport: readStatistics,
		render: (loaded) => {
			payload = loaded;
			// A snapshot that predates lenses refuses the requested one and is
			// drawn combined. The address has to follow what is on screen, or a
			// reader would copy a "?lens=wiki" link to a page showing everything.
			lens = lensDocument(loaded, lens).lens;
			rememberLens(lens);
			return statisticsHTML(loaded, lens);
		},
		renderLoading: loadingHTML,
		renderError: errorHTML
	})();
	const root = document.querySelector("[data-statistics-root]");
	if (!(root instanceof HTMLElement)) return;
	// Delegated from the root, which outlives every re-render the report does:
	// the radios themselves are replaced on each render, and a listener bound
	// to them would be thrown away with the markup it was on.
	root.addEventListener("change", (event) => {
		const option = event.target;
		if (!payload || !(option instanceof HTMLInputElement) || !option.hasAttribute("data-statistics-lens-option")) {
			return;
		}
		const selected = LENSES.find((entry) => entry.key === option.value);
		if (!selected) return;
		lens = selected.key;
		rememberLens(lens);
		root.innerHTML = statisticsHTML(payload, lens);
		// The radio that was just clicked no longer exists. Without this the
		// focus ring lands back on <body> and a keyboard user loses their place
		// in a control they are likely to try more than once.
		const restored = root.querySelector(`[data-statistics-lens-option][value="${CSS.escape(lens)}"]`);
		if (restored instanceof HTMLElement) restored.focus();
	});
}

export function viewStatistics() {
	return {
		title: t("statistics.docTitle", "Statistics — Toolhub"),
		html: `<div class="container page statistics-page" data-statistics-root>${loadingHTML()}</div>`,
		mount: mountStatistics,
		styles: [STYLESHEET]
	};
}

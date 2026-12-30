// SPDX-License-Identifier: GPL-3.0-or-later
import { readCoverageReport } from "../lib/core/reports.js";
import { isJsonArray, isJsonRecord } from "../lib/core/json.js";
import { esc } from "../lib/core/dom.js";
import { mountJsonReport } from "../lib/organisms/json-report.js";
import { t } from "../lib/core/i18n.js";
import { formatCount as count, formatDateTime } from "../lib/core/util.js";
import { button } from "../lib/atoms/button.js";
import { loadingRegion, skeletonLine } from "../lib/molecules/skeleton.js";

export const STYLESHEET = "/styles/data-layer.css";

const SKELETON_ROWS = 8;

/** @type {Record<string, () => string>} */
const FIELD_LABELS = {
	api_url: () => t("dataLayer.fieldApiUrl", "API URL"),
	available_ui_languages: () => t("dataLayer.fieldAvailableUiLanguages", "Interface languages"),
	bot_username: () => t("dataLayer.fieldBotUsername", "Bot username"),
	bugtracker_url: () => t("dataLayer.fieldBugtrackerUrl", "Bug tracker URL"),
	content_types: () => t("dataLayer.fieldContentTypes", "Content types"),
	developer_docs_url: () => t("dataLayer.fieldDeveloperDocsUrl", "Developer documentation"),
	description: () => t("dataLayer.fieldDescription", "Description"),
	feedback_url: () => t("dataLayer.fieldFeedbackUrl", "Feedback URL"),
	for_wikis: () => t("dataLayer.fieldForWikis", "Wikimedia projects"),
	icon: () => t("dataLayer.fieldIcon", "Icon"),
	keywords: () => t("dataLayer.fieldKeywords", "Keywords"),
	license: () => t("dataLayer.fieldLicense", "License"),
	openhub_id: () => t("dataLayer.fieldOpenhubId", "OpenHub ID"),
	privacy_policy_url: () => t("dataLayer.fieldPrivacyPolicyUrl", "Privacy policy URL"),
	replaced_by: () => t("dataLayer.fieldReplacedBy", "Replaced by"),
	repository: () => t("dataLayer.fieldRepository", "Repository"),
	sponsor: () => t("dataLayer.fieldSponsor", "Sponsor"),
	subject_domains: () => t("dataLayer.fieldSubjectDomains", "Subject domains"),
	subtitle: () => t("dataLayer.fieldSubtitle", "Subtitle"),
	tasks: () => t("dataLayer.fieldTasks", "Tasks"),
	technology_used: () => t("dataLayer.fieldTechnologyUsed", "Technology"),
	title: () => t("dataLayer.fieldTitle", "Title"),
	tool: () => t("dataLayer.fieldTool", "Tool"),
	tool_type: () => t("dataLayer.fieldToolType", "Tool type"),
	toolinfo_url: () => t("dataLayer.fieldToolinfoUrl", "Toolinfo URL"),
	translate_url: () => t("dataLayer.fieldTranslateUrl", "Translate URL"),
	url: () => t("dataLayer.fieldUrl", "Tool URL"),
	url_alternates: () => t("dataLayer.fieldUrlAlternates", "Alternate URLs"),
	user_docs_url: () => t("dataLayer.fieldUserDocsUrl", "User documentation"),
	wikidata_qid: () => t("dataLayer.fieldWikidataQid", "Wikidata ID")
};

/** @param {unknown} value */
const dateLabel = (value) => formatDateTime(value, t("dataLayer.dateUnavailable", "Date unavailable"));

/** @param {string} value */
function fieldLabel(value) {
	const known = FIELD_LABELS[value];
	return known ? known() : value.replaceAll(/[_-]+/g, " ").replace(/^./, (letter) => letter.toUpperCase());
}

/**
 * The buckets in reading order, strongest assertion first. Named once because
 * the order was spelled out at four call sites, and a bucket added to the
 * report but missed at one of them vanishes from that view while still
 * counting towards the total it is drawn against.
 * @type {readonly string[]}
 */
const BUCKETS = ["human", "toolinfo", "code", "convention", "ai"];

/**
 * The five buckets, in reading order, with the label and the one-line claim
 * each makes about who supplied a value.
 * @param {string} bucket
 */
function bucketLabel(bucket) {
	switch (bucket) {
		case "human":
			return t("dataLayer.bucketHuman", "Human");
		case "toolinfo":
			return t("dataLayer.bucketToolinfo", "Toolinfo");
		case "code":
			return t("dataLayer.bucketCode", "Code analysis");
		case "convention":
			return t("dataLayer.bucketConvention", "Convention");
		case "ai":
			return t("dataLayer.bucketAi", "AI generated");
		default:
			return bucket;
	}
}

/** @param {string} bucket */
function bucketBlurb(bucket) {
	switch (bucket) {
		case "human":
			return t(
				"dataLayer.bucketHumanBlurb",
				"A person wrote this: a reviewed local correction, or a fact declared on a wiki."
			);
		case "toolinfo":
			return t(
				"dataLayer.bucketToolinfoBlurb",
				"A machine-readable toolinfo record declared it — the official catalog or a feed it points at."
			);
		case "code":
			return t(
				"dataLayer.bucketCodeBlurb",
				"Read off the source code by static analysis. Nobody asserted it, but it can fill an empty field."
			);
		case "convention":
			return t(
				"dataLayer.bucketConventionBlurb",
				"Follows from a naming rule rather than from anything anybody wrote — a wiki page's talk page is where that page is discussed. Fill-only."
			);
		case "ai":
			return t(
				"dataLayer.bucketAiBlurb",
				"Written by a language model. Fill-only: it never replaces a value another source stated."
			);
		default:
			return "";
	}
}

/**
 * One stacked bar of per-bucket counts, plus the unfilled remainder.
 * @param {Record<string,unknown>} primary @param {number} total @param {number} filled
 */
function stackedBar(primary, total, filled) {
	if (!total) return "";
	const segments = BUCKETS.map((bucket) => ({ bucket, value: Number(primary[bucket]) || 0 }))
		.filter((segment) => segment.value > 0)
		.map(
			(segment) =>
				`<span class="data-layer-bar__seg data-layer-bar__seg--${esc(segment.bucket)}" style="--share:${(segment.value * 100) / total}" title="${esc(`${bucketLabel(segment.bucket)}: ${count(segment.value)}`)}"></span>`
		)
		.join("");
	const missing = Math.max(0, total - filled);
	const rest =
		missing > 0
			? `<span class="data-layer-bar__seg data-layer-bar__seg--missing" style="--share:${(missing * 100) / total}" title="${esc(`${t("dataLayer.missing", "Not filled")}: ${count(missing)}`)}"></span>`
			: "";
	return `<div class="data-layer-bar" role="img" aria-label="${esc(barLabel(primary, missing))}">${segments}${rest}</div>`;
}

/** @param {Record<string,unknown>} primary @param {number} missing */
function barLabel(primary, missing) {
	const parts = BUCKETS.filter((bucket) => (Number(primary[bucket]) || 0) > 0).map(
		(bucket) => `${bucketLabel(bucket)} ${count(primary[bucket])}`
	);
	if (missing > 0) parts.push(`${t("dataLayer.missing", "Not filled")} ${count(missing)}`);
	return parts.join(", ");
}

/** @param {Record<string,unknown>} payload */
function legendHTML(payload) {
	const sources = isJsonRecord(payload.sourcesByBucket) ? payload.sourcesByBucket : {};
	const confidence = isJsonRecord(payload.sourceConfidence) ? payload.sourceConfidence : {};
	return `<section class="data-layer-legend" aria-labelledby="data-layer-legend-title">
		<h2 id="data-layer-legend-title">${esc(t("dataLayer.legendTitle", "Where a value can come from"))}</h2>
		<p class="data-layer-legend__intro">${esc(t("dataLayer.legendIntro", "Each field is attributed to the single highest-confidence source that supplied its effective value."))}</p>
		<dl class="data-layer-legend__list">
			${BUCKETS.map((bucket) => {
				const names = isJsonArray(sources[bucket])
					? sources[bucket].filter((name) => typeof name === "string")
					: [];
				const chips = names
					.map(
						(name) =>
							`<li><code>${esc(name)}</code><span>${esc(String(confidence[name] ?? "—"))}</span></li>`
					)
					.join("");
				return `<div class="data-layer-legend__item">
						<dt><span class="data-layer-swatch data-layer-swatch--${esc(bucket)}" aria-hidden="true"></span>${esc(bucketLabel(bucket))}</dt>
						<dd><p>${esc(bucketBlurb(bucket))}</p><ul class="data-layer-sources">${chips}</ul></dd>
					</div>`;
			}).join("")}
		</dl>
	</section>`;
}

/** @param {Record<string,unknown>} payload */
function summaryHTML(payload) {
	const overall = isJsonRecord(payload.overall) ? payload.overall : {};
	const tools = Number(payload.tools) || 0;
	const primary = isJsonRecord(overall.primary) ? overall.primary : {};
	const filled = Number(overall.filled) || 0;
	const slots = Number(overall.slots) || 0;
	return `<section class="data-layer-summary" aria-labelledby="data-layer-summary-title">
		<h2 id="data-layer-summary-title">${esc(t("dataLayer.summaryTitle", "Overall filling"))}</h2>
		<p class="data-layer-summary__lead">${esc(
			t("dataLayer.summaryLead", "Across every projected field on every tool.")
		)}</p>
		<p class="data-layer-summary__figure"><strong>${esc(`${count(filled)} / ${count(slots)}`)}</strong><span>${esc(`${Number(overall.percent) || 0}%`)}</span></p>
		${stackedBar(primary, slots, filled)}
		<dl class="data-layer-ledger">
			${BUCKETS.map(
				(bucket) =>
					`<div class="data-layer-ledger__cell"><dt><span class="data-layer-swatch data-layer-swatch--${esc(bucket)}" aria-hidden="true"></span>${esc(bucketLabel(bucket))}</dt><dd>${esc(count(primary[bucket]))}</dd></div>`
			).join("")}
			<div class="data-layer-ledger__cell"><dt>${esc(t("dataLayer.toolsCounted", "Tools counted"))}</dt><dd>${esc(count(tools))}</dd></div>
			<div class="data-layer-ledger__cell"><dt>${esc(t("dataLayer.toolsPending", "Not yet projected"))}</dt><dd>${esc(count(payload.pendingTools))}</dd></div>
		</dl>
	</section>`;
}

/** @param {Record<string,unknown>&{fields:Record<string,unknown>[]}} payload */
function fieldsHTML(payload) {
	const tools = Number(payload.tools) || 0;
	const fields = payload.fields;
	const rows = fields
		.map(
			(entry) => `<tr>
				<th scope="row">
					<span class="data-layer-field">${esc(fieldLabel(String(entry.field || "")))}</span>
					<code>${esc(String(entry.field || ""))}</code>
					${entry.kind === "list" ? `<span class="data-layer-tag">${esc(t("dataLayer.listField", "list"))}</span>` : ""}
				</th>
				<td class="data-layer-cell--figure"><strong>${esc(`${Number(entry.percent) || 0}%`)}</strong><span>${esc(`${count(entry.filled)} / ${count(tools)}`)}</span></td>
				<td class="data-layer-cell--bar">${stackedBar(isJsonRecord(entry.primary) ? entry.primary : {}, tools, Number(entry.filled) || 0)}</td>
			</tr>`
		)
		.join("");
	return `<section class="data-layer-fields" aria-labelledby="data-layer-fields-title">
		<h2 id="data-layer-fields-title">${esc(t("dataLayer.fieldsTitle", "Filling by field"))}</h2>
		<p class="data-layer-fields__intro">${esc(
			t(
				"dataLayer.fieldsIntro",
				"Every projected field, most complete first, with the source that supplied each value."
			)
		)}</p>
		<div class="data-layer-table-wrap">
			<table class="data-layer-table">
				<thead><tr>
					<th scope="col">${esc(t("dataLayer.colField", "Field"))}</th>
					<th scope="col">${esc(t("dataLayer.colFilled", "Filled"))}</th>
					<th scope="col">${esc(t("dataLayer.colSources", "By source"))}</th>
				</tr></thead>
				<tbody>${rows}</tbody>
			</table>
		</div>
	</section>`;
}

/** @param {Record<string,unknown>} payload */
export function dataLayerHTML(payload) {
	const fields = isJsonArray(payload.fields) ? payload.fields.filter((row) => isJsonRecord(row)) : [];
	// Sorting here rather than in the snapshot: the payload is a stable
	// document other clients read by field name, and the ordering is a
	// presentation choice this page makes.
	fields.sort((a, b) => (Number(b.percent) || 0) - (Number(a.percent) || 0));
	const ordered = { ...payload, fields };
	return `<article class="data-layer-report">
		<header class="data-layer-report__head">
			<div>
				<p class="data-layer-eyebrow">${esc(t("dataLayer.eyebrow", "Data layer"))}</p>
				<h1>${esc(t("dataLayer.title", "How the catalog got filled in"))}</h1>
				<p class="data-layer-intro">${esc(
					t(
						"dataLayer.intro",
						"Every value in the local catalog carries the evidence that produced it. This is what is filled, what is missing, and who supplied the rest."
					)
				)}</p>
			</div>
			<p class="data-layer-generated">${esc(t("dataLayer.generated", "Snapshot taken"))} ${esc(dateLabel(payload.generatedAt))}</p>
		</header>
		${summaryHTML(payload)}
		${fieldsHTML(ordered)}
		${legendHTML(payload)}
	</article>`;
}

const loadingHTML = () =>
	loadingRegion({
		label: t("dataLayer.loading", "Reading catalog provenance"),
		className: "data-layer-loading",
		bodyClass: "data-layer-report",
		body: `<header class="data-layer-report__head">
			<div>
				${skeletonLine("skeleton--w-xs")}
				${skeletonLine("skeleton-page__title skeleton--w-md")}
				${skeletonLine("skeleton-page__intro skeleton--w-xl")}
			</div>
			<p>${skeletonLine("skeleton--w-lg")}</p>
		</header>
		<div class="data-layer-skeleton">${`<p>${skeletonLine("skeleton--w-xl")}</p>`.repeat(SKELETON_ROWS)}</div>`
	});

const errorHTML = () =>
	`<div class="data-layer-error" role="alert"><h1>${esc(t("dataLayer.errorTitle", "The data layer report is temporarily unavailable"))}</h1><p>${esc(t("dataLayer.errorBody", "The last provenance snapshot could not be loaded."))}</p>${button(t("dataLayer.retry", "Try again"), { attrs: "data-data-layer-retry" })}</div>`;

const mountDataLayer = mountJsonReport({
	name: "data-layer",
	readReport: readCoverageReport,
	render: dataLayerHTML,
	renderLoading: loadingHTML,
	renderError: errorHTML
});

export function viewDataLayer() {
	return {
		title: t("dataLayer.docTitle", "Data layer — Toolhub"),
		html: `<div class="container page data-layer-page" data-data-layer-root>${loadingHTML()}</div>`,
		mount: mountDataLayer,
		styles: [STYLESHEET]
	};
}

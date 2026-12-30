// SPDX-License-Identifier: GPL-3.0-or-later
import { routeSignal } from "./route-signal.js";
import { reportFailure } from "../lib/core/failures.js";
import { dirAttrs, esc } from "../lib/core/dom.js";
import { INDEX } from "../lib/core/api.js";
import { t, tWithElements } from "../lib/core/i18n.js";
import { DEMO_KEYS, withDemoFixture } from "../lib/core/store.js";
import { completeness } from "../lib/core/signals.js";
import { avatar, toolIcon } from "../lib/atoms/avatar.js";
import { completenessList, completenessMeter, endorsementChip, statusBadge } from "../lib/atoms/badges.js";
import { button, iconButton } from "../lib/atoms/button.js";
import { TOOL_TYPES, fArea, fCheck, fInput, fSelect } from "../lib/atoms/form-fields.js";
import { ICON_NAMES, icon } from "../lib/atoms/icon.js";
import { glanceChips, keywordTags, linkOut, metaItem, wikiLabel } from "../lib/atoms/labels.js";
import { renderFacetGroup } from "../lib/molecules/facet-group.js";
import { favBtn, saveToListControl } from "../lib/organisms/save-controls.js";
import { renderPager } from "../lib/molecules/pager.js";

import { communityColors, forceGraph } from "../lib/organisms/force-graph.js";
import { grid } from "../lib/organisms/grid.js";
import { listCard } from "../lib/organisms/list-card.js";
import { quickViewBody } from "../lib/organisms/quickview.js";
import { toolCard } from "../lib/organisms/tool-card.js";
import {
	FIXTURE_FACET_GROUP,
	FIXTURE_FACETS,
	FIXTURE_LIST,
	FIXTURE_SELECTED_FACETS,
	FIXTURE_TOOL,
	FIXTURE_TOOL_DEPRECATED,
	FIXTURE_TOOL_EXPERIMENTAL
} from "./_fixtures.js";

// The fixtures are now complete, type-checked `Tool`s (see _fixtures.js) — no cast.
const SG_TOOL = FIXTURE_TOOL;
const SG_TOOL_DEPRECATED = FIXTURE_TOOL_DEPRECATED;
const SG_TOOL_EXPERIMENTAL = FIXTURE_TOOL_EXPERIMENTAL;
const STYLEGUIDE_TOOLS = [SG_TOOL, SG_TOOL_DEPRECATED, SG_TOOL_EXPERIMENTAL];
const STYLEGUIDE_ACCOUNT_NAME = "Amina Hassan";
export const STYLESHEET = "/styles/styleguide.css";
const QUICK_VIEW_BUTTON_STYLE =
	"appearance: none; border: 0; background: none; padding: 0; color: inherit; font-family: inherit; text-align: start; cursor: pointer;";
const STYLEGUIDE_GRAPH = {
	communityMeta: [
		{ id: 0, label: "commons", size: 3 },
		{ id: 1, label: "wikidata", size: 3 }
	],
	nodes: [
		{ id: "upload", title: "Commons Upload", community: 0, weight: 8, fits: true },
		{ id: "pattypan", title: "Pattypan", community: 0, weight: 6 },
		{ id: "map", title: "WLM Map", community: 0, weight: 5 },
		{ id: "query", title: "Query Helper", community: 1, weight: 7 },
		{ id: "reconcile", title: "Reconcile Tool", community: 1, weight: 5 },
		{ id: "citations", title: "Citation Helper", community: 1, weight: 4 }
	],
	edges: [
		{ source: "upload", target: "pattypan", weight: 0.82 },
		{ source: "upload", target: "map", weight: 0.68 },
		{ source: "pattypan", target: "map", weight: 0.55 },
		{ source: "query", target: "reconcile", weight: 0.78 },
		{ source: "query", target: "citations", weight: 0.52 },
		{ source: "map", target: "query", weight: 0.22 }
	]
};

const FALLBACK_TOKENS = {
	colors: [
		"--color-surface",
		"--color-surface-muted",
		"--color-surface-pattern",
		"--color-row-hover",
		"--color-overlay-modal",
		"--color-badge-neutral",
		"--color-border",
		"--color-border-hover",
		"--color-border-accent",
		"--color-text",
		"--color-text-secondary",
		"--color-text-muted",
		"--color-progressive",
		"--color-progressive-hover",
		"--color-progressive-subtle",
		"--color-interactive-subtle",
		"--color-hero-tint",
		"--color-favorite",
		"--color-success",
		"--color-success-subtle",
		"--color-destructive",
		"--color-destructive-subtle",
		"--color-warning",
		"--color-warning-subtle",
		"--color-warning-text"
	],
	wmf: [
		"--wmf-white",
		"--wmf-green-aaa",
		"--wmf-blue-aaa",
		"--wmf-red-aaa",
		"--wmf-orange",
		"--wmf-yellow",
		"--wmf-purple",
		"--wmf-red-light",
		"--wmf-orange-light",
		"--wmf-green-light"
	],
	fs: [
		"--fs-micro",
		"--fs-small",
		"--fs-caption",
		"--fs-body",
		"--fs-subtitle",
		"--fs-title",
		"--fs-headline",
		"--fs-display"
	],
	layout: ["--container-wide"],
	radius: ["--radius-sm", "--radius-md", "--radius-lg", "--radius-pill"],
	shadow: ["--shadow", "--shadow-hover", "--shadow-popover", "--shadow-modal", "--shadow-sm"],
	space: [
		"--space-0",
		"--space-1",
		"--space-2",
		"--space-3",
		"--space-4",
		"--space-5",
		"--space-6",
		"--space-7",
		"--space-8"
	]
};

function seedFixtureIndex() {
	STYLEGUIDE_TOOLS.forEach((tool) => {
		/** @type {Record<string, Tool>} */ (INDEX)[tool.name] = tool;
	});
}

/** @param {() => string} render */
function withStyleguideDemoState(render) {
	const lists = [
		{
			id: "demo-styleguide-campaign",
			title: FIXTURE_LIST.title,
			description: FIXTURE_LIST.description,
			tools: [SG_TOOL.name, SG_TOOL_EXPERIMENTAL.name]
		},
		{
			id: "demo-styleguide-thanks",
			title: "Tools to thank",
			// Stryker disable next-line StringLiteral: saveToListControl renders only list titles + the target tool's membership, never a list's description — equivalent.
			description: "Tools whose maintainers deserve appreciation.",
			// Stryker disable next-line ArrayDeclaration: this list's tools only determine whether SG_TOOL_DEPRECATED is a member; SG_TOOL (the rendered control's target) is absent either way — equivalent.
			tools: [SG_TOOL_DEPRECATED.name]
		}
	];
	return withDemoFixture(
		{
			[DEMO_KEYS.favorites]: [SG_TOOL_DEPRECATED.name],
			[DEMO_KEYS.lists]: lists
		},
		render
	);
}

function fitChipExample() {
	// fitChip(tool) for a context-fitting tool returns exactly this markup; the
	// styleguide just shows the chip, so render it directly (no context juggling).
	return `<span class="signal signal--fit">${icon("check")} ${t("styleguide.fitChip", "Fits you")}</span>`;
}

function listingCompletenessExample() {
	const complete = completeness(SG_TOOL);
	return `<div class="panel">
		<h3 class="panel__title">${t("styleguide.listingCompleteness", "Listing completeness")}</h3>
		${completenessMeter(complete)}
		${completenessList(complete)}
	</div>`;
}

function fitControlExample() {
	const buildSearchLabel = t("styleguide.intentSearchLabel", "Build a tool search");
	return `<form class="intent">
		<div class="intent__sentence" aria-label="${esc(buildSearchLabel)}">
			<span class="intent__copy">${t("styleguide.intentPrefix", "I want to see tools")}</span>
			<span class="intent__choice"><button class="intent__word" type="button" aria-haspopup="menu" aria-expanded="false"><span>${t("styleguide.intentMadeFor", "made for")}</span></button></span>
			<span class="intent__choice"><button class="intent__word" type="button" aria-haspopup="menu" aria-expanded="false"><span>${t("styleguide.intentEditors", "editors")}</span></button></span>
			<span class="intent__copy">${t("styleguide.intentOn", "on")}</span>
			<span class="intent__choice"><button class="intent__word" type="button" aria-haspopup="menu" aria-expanded="false"><span>Wikidata</span></button></span>
			<button class="intent__go" type="submit">${t("styleguide.intentSubmit", "See tools")}</button>
			<button class="intent__clear" type="button">${t("styleguide.intentClear", "clear")}</button>
		</div>
	</form>`;
}

function fullHeroIntentExample() {
	const buildSearchLabel = t("styleguide.intentSearchLabel", "Build a tool search");
	return `<form class="intent">
		<div class="intent__sentence" aria-label="${esc(buildSearchLabel)}">
			<span class="intent__copy">${t("styleguide.intentPrefix", "I want to see tools")}</span>
			<span class="intent__choice"><button class="intent__word" type="button" aria-haspopup="menu" aria-expanded="false"><span>${t("styleguide.intentMadeFor", "made for")}</span></button></span>
			<span class="intent__choice"><button class="intent__word" type="button" aria-haspopup="menu" aria-expanded="false"><span>${t("styleguide.intentAnyone", "anyone")}</span></button></span>
			<span class="intent__copy">${t("styleguide.intentOn", "on")}</span>
			<span class="intent__choice"><button class="intent__word" type="button" aria-haspopup="menu" aria-expanded="false"><span>${t("styleguide.intentAnyProject", "any project")}</span></button></span>
			<button class="intent__go" type="submit">${t("styleguide.intentSubmit", "See tools")}</button>
			<button class="intent__clear" type="button" disabled>${t("styleguide.intentClear", "clear")}</button>
		</div>
	</form>`;
}

function accountButtonExample() {
	return `<div class="acct">
		<button class="acct__btn" id="sg-acct-btn" type="button" aria-haspopup="true" aria-expanded="false" aria-controls="sg-acct-menu">
			${avatar(STYLEGUIDE_ACCOUNT_NAME, "avatar--sm")}
			<span class="acct__name">${esc(STYLEGUIDE_ACCOUNT_NAME)}</span>
			${icon("chevronDown", "acct__caret")}
		</button>
	</div>`;
}

function quickViewCloseExample() {
	return `<div class="sg-qv-close-frame">
		<button class="qv__x" type="button" aria-label="${esc(t("styleguide.closeQuickViewLabel", "Close quick view"))}">${icon("close")}</button>
	</div>`;
}

function listEditorControlsExample() {
	// Stryker disable next-line StringLiteral,ObjectLiteral: explicit default variant "outline" — equivalent to omitting it.
	const addBtn = button(t("styleguide.listEditor.add", "Add"), { variant: "outline" });
	return `<div class="sg-control-stack">
		<h2 class="le__h2">${t("styleguide.listEditor.tools", "Tools")} <span class="le__count">${t("styleguide.listEditor.twoTools", "2 tools")}</span></h2>
		<p class="le__ro">${tWithElements("styleguide.listEditor.name", "Name: $1", { html: "<code>commons-upload-helper</code>" })}</p>
		<div class="le__add">
			<input class="le__input" type="search" aria-label="${esc(t("styleguide.listEditor.searchToolsToAdd", "Search tools to add"))}" placeholder="${esc(t("styleguide.listEditor.searchToolsToAddPlaceholder", "Search tools to add..."))}" autocomplete="off" />
			${addBtn}
		</div>
		<div class="le__results">
			<button class="le__result" type="button">${icon("add")} <span>Wiki Loves Monuments map</span></button>
			<button class="le__result is-in" type="button" disabled>${icon("check")} <span>Commons Pattypan</span></button>
		</div>
		<p class="le__searching">${t("styleguide.listEditor.searching", "Searching...")}</p>
		<ol class="le__tools">
			<li data-tn="citation-helper"><span class="le__tn"${dirAttrs("citation-helper")}>citation-helper</span>
				<span class="le__rowact">
					${iconButton("chevronUp", t("styleguide.listEditor.moveUp", "Move up"), { size: "sm", attrs: 'data-move="up"' })}
					${iconButton("chevronDown", t("styleguide.listEditor.moveDown", "Move down"), { size: "sm", attrs: 'data-move="down"' })}
					${iconButton("close", t("styleguide.listEditor.removeFromList", "Remove from list"), { size: "sm", variant: "danger", attrs: "data-rm" })}
				</span>
			</li>
			<li class="le__empty">${t("styleguide.listEditor.empty", "No more tools in this list.")}</li>
		</ol>
		<div class="le__actions">
			${button(t("styleguide.listEditor.saveList", "Save list"), { variant: "primary" })}
			${button(t("styleguide.listEditor.deleteList", "Delete list"), { variant: "danger", cls: "le__delete" })}
		</div>
	</div>`;
}

function navIconButtonExample() {
	return `<a class="icon-btn" href="/search">${icon("search")} ${t("styleguide.search", "Search")}</a>`;
}

function relatedToolsExample() {
	const relatedTool = {
		name: "osm-commons-map",
		title: "OpenStreetMap Commons Map",
		maintainer: "Maps team"
	};
	const chips = ["maps", "OpenStreetMap", "Commons"]
		.map((label) => `<span class="tag">${esc(label)}</span>`)
		.join("");
	return `<div class="sg-related-frame">
		<section class="related" aria-labelledby="sg-related-title">
			<div class="section-head"><h2 id="sg-related-title">${t("styleguide.relatedTools", "Related tools")}</h2></div>
			<p class="related__subtitle">${t("styleguide.relatedToolsSubtitle", "Overlapping function and scope, by shared metadata.")}</p>
			<div class="related__list">
				<article class="related__item" data-tool="${esc(relatedTool.name)}">
					${avatar(relatedTool.title)}
					<div class="related__body">
						<button class="related__title" type="button" data-tool="${esc(relatedTool.name)}" aria-label="${esc(t("styleguide.quickLookTool", "Quick look: $1", relatedTool.title))}" style="${QUICK_VIEW_BUTTON_STYLE}"${dirAttrs(relatedTool.title)}>${esc(relatedTool.title)}</button>
						<div class="related__maint">${tWithElements("styleguide.byMaintainer", "by $1", { html: `<span${dirAttrs(relatedTool.maintainer)}>${esc(relatedTool.maintainer)}</span>` })}</div>
						<div class="related__chips">${chips}</div>
					</div>
				</article>
			</div>
		</section>
	</div>`;
}

function forceGraphExample() {
	const colors = communityColors(STYLEGUIDE_GRAPH.communityMeta);
	const legend = STYLEGUIDE_GRAPH.communityMeta
		.map(
			(community) => `
		<span class="graph__legend-item"><span class="graph__swatch" style="background: ${esc(colors.get(community.id))}"></span><span class="graph__legend-text">${esc(community.label)} <span class="graph__legend-count">(${esc(String(community.size))})</span></span></span>`
		)
		.join("");
	return `<div class="sg-force-graph-frame">
		<div class="graph graph--sg">
			<div id="sg-force-graph" class="graph__canvas"></div>
			<div class="graph__legend" role="group" aria-label="${esc(t("styleguide.exampleGraphLegendLabel", "Example graph legend"))}">
				${legend}
				<span class="graph__legend-item"><span class="graph__swatch graph__swatch--halo"></span><span class="graph__legend-text">${t("styleguide.fitChip", "Fits you")}</span></span>
			</div>
		</div>
	</div>`;
}

function chromeNavExample() {
	return `<div class="sg-chrome-frame">
		<header class="nav">
			<div class="nav__inner">
				<a class="brand" href="/">
					<img class="brand__logo" src="img/toolhub-logo.svg?v=2" alt="" width="34" height="34" />
					<span class="brand__name">Toolhub</span>
				</a>
				<nav class="nav__links" aria-label="${esc(t("styleguide.primaryNavigationLabel", "Primary"))}">
					<a href="/search">${t("styleguide.nav.tools", "Tools")}</a>
					<a href="/lists">${t("styleguide.nav.lists", "Lists")}</a>
					<a href="/recent">${t("styleguide.nav.recent", "Recent")}</a>
				</nav>
				<div class="nav__actions">
					<a class="icon-btn" href="/search">${icon("search")} ${t("styleguide.search", "Search")}</a>
					${accountButtonExample()}
				</div>
			</div>
		</header>
	</div>`;
}

function footerExample() {
	return `<div class="sg-chrome-frame">
		<footer class="footer">
			<div class="footer__cols">
				<nav class="footer__col" aria-label="${esc(t("styleguide.footer.discoverLabel", "Discover"))}">
					<h2>${t("styleguide.footer.discover", "Discover")}</h2>
					<a href="/search">${t("styleguide.footer.browseTools", "Browse tools")}</a>
					<a href="/lists">${t("styleguide.nav.lists", "Lists")}</a>
					<a href="/people">${t("styleguide.footer.people", "People")}</a>
					<a href="/recent">${t("styleguide.footer.recentChanges", "Recent changes")}</a>
				</nav>
				<nav class="footer__col" aria-label="${esc(t("styleguide.footer.maintainLabel", "Maintain"))}">
					<h2>${t("styleguide.footer.maintain", "Maintain")}</h2>
					<a href="/my-lists">${t("styleguide.footer.yourLists", "Your lists")}</a>
					<a href="/my-tools">${t("styleguide.footer.myTools", "My tools")}</a>
					<a href="/favorites">${t("styleguide.footer.favorites", "Favorites")}</a>
					<a href="/contribute">${t("styleguide.helpMaintainToolhub", "Help maintain Toolhub Evolved")}</a>
				</nav>
				<nav class="footer__col" aria-label="${esc(t("styleguide.footer.projectLabel", "Project"))}">
					<h2>${t("styleguide.footer.project", "Project")}</h2>
					<a href="/api-docs">${t("styleguide.apiExplorer", "API explorer")}</a>
					<a href="/health-score">${t("styleguide.footer.healthScoreSystem", "Health score system")}</a>
					<a href="/styleguide">${t("styleguide.designSystem", "Design system")}</a>
					<a href="https://phabricator.wikimedia.org/tag/toolhub/" target="_blank" rel="noopener nofollow">${t("styleguide.footer.reportIssue", "Report an issue")} ${icon("external")}</a>
				</nav>
				<nav class="footer__col" aria-label="${esc(t("styleguide.footer.aboutLabel", "About"))}">
					<h2>${t("styleguide.footer.about", "About")}</h2>
					<a href="/about">${t("styleguide.aboutToolhub", "About Toolhub")}</a>
					<a href="/help">${t("styleguide.help", "Help")}</a>
					<a href="/privacy">${t("styleguide.footer.privacyPolicy", "Privacy policy")}</a>
					<a href="/rules-of-engagement">${t("styleguide.rulesOfEngagement", "Rules of Engagement")}</a>
				</nav>
			</div>
			<div class="footer__bottom">
				<a class="footer__maintain" href="/contribute">${icon("tools")} ${t("styleguide.helpMaintainToolhub", "Help maintain Toolhub Evolved")}</a>
				<span class="footer__legal">${tWithElements("styleguide.footer.legal", "Catalog content under $1 · $2", { html: '<a href="https://creativecommons.org/publicdomain/zero/1.0/" target="_blank" rel="noopener nofollow">CC0</a>' }, { html: '<a href="https://github.com/schiste/toolhub-evolved" target="_blank" rel="noopener nofollow">Toolhub Evolved v0.2.0</a>' })}</span>
				<span class="footer__note">${t("styleguide.footer.note", "Local Toolhub replica · Evolved overlay")}</span>
			</div>
		</footer>
	</div>`;
}

function mockupBannerExample() {
	return `<div class="sg-chrome-frame sg-chrome-frame--tight">
		<div class="mockup-banner" role="region" aria-label="${esc(t("styleguide.featureStatusNoticeLabel", "Feature status notice"))}" data-sitenotice>
			<span class="mockup-banner__txt">${t("styleguide.banner.previewText", "Evolved preview: synchronized Toolhub data with Evolved additions.")} <span class="mock-tag">${t("styleguide.banner.hybrid", "Hybrid")}</span></span>
			<a class="mockup-banner__link" href="/experiments">${t("styleguide.banner.featureStatus", "Feature status")}</a>
			<a class="mockup-banner__link" href="/rules-of-engagement">${t("styleguide.rulesOfEngagement", "Rules of Engagement")}</a>
			<button class="mockup-banner__close" type="button" aria-label="${esc(t("styleguide.dismissSiteNoticeLabel", "Dismiss site notice"))}">${icon("close")}</button>
		</div>
	</div>`;
}

function fullHeroExample() {
	return `<div class="sg-hero-frame">
		<section class="hero">
			<h1 class="hero__title">${t("styleguide.heroTitle", "The community catalog of Wikimedia tools")}</h1>
			<div class="hero__explore">
				${fullHeroIntentExample()}
			</div>
			<div class="hero__or" aria-hidden="true">${t("styleguide.or", "or")}</div>
			<form class="search" role="search">
				<label for="sg-home-q" class="skip-label">${t("styleguide.searchTools", "Search tools")}</label>
				<input id="sg-home-q" class="search__input" type="search" aria-label="${esc(t("styleguide.searchTools", "Search tools"))}" placeholder="${esc(t("styleguide.searchToolsPlaceholder", "Search 2,474 tools..."))}" autocomplete="off" />
				${button(t("styleguide.search", "Search"), { variant: "primary", type: "submit", cls: "search__btn" })}
			</form>
		</section>
	</div>`;
}

function pageHeaderExample() {
	return `<div class="page sg-page-demo">
		<h1 class="page__title">${t("styleguide.browseTools", "Browse tools")}</h1>
		<p class="page__intro">${t("styleguide.pageHeaderIntro", "Search, filter, and compare tools maintained by the Wikimedia community.")}</p>
		<div class="section-head"><h2>${t("styleguide.featuredTools", "Featured tools")}</h2><a class="link" href="/search">${t("styleguide.viewAll", "View all")}</a></div>
	</div>`;
}

function layoutExample() {
	return `<div class="layout sg-layout-demo">
		<div class="layout__main">
			<div class="section-head"><h2>${t("styleguide.mainContent", "Main content")}</h2><a class="link" href="/search">${t("styleguide.viewAll", "View all")}</a></div>
			<div class="sg-schematic">${t("styleguide.layoutSchematic", "Cards, search results, or detail content")}</div>
		</div>
		<aside class="layout__side">
			<div class="panel"><h3 class="panel__title">${t("styleguide.sidebar", "Sidebar")}</h3><p class="sg-note">${t("styleguide.sidebarNote", "Panels and supporting navigation.")}</p></div>
		</aside>
	</div>`;
}

function backAndLinkExample() {
	return `<div class="sg-control-stack">
		<a class="back" href="/search">${t("styleguide.backToTools", "← Back to tools")}</a>
		<a class="link" href="/lists">${t("styleguide.viewAllLists", "View all lists")}</a>
	</div>`;
}

function emptyStateExample() {
	return `<p class="empty">${t("styleguide.emptyState", "No tools match these filters.")}</p>`;
}

function loadingExample() {
	return `<div class="loading sg-loading-demo" role="status" aria-live="polite">
		<span class="spinner" aria-hidden="true"></span><span class="skip-label">${t("styleguide.loading", "Loading")}</span>
	</div>`;
}

function errorPageExample() {
	return `<div class="errorpage sg-error-demo">
		<h1>${t("styleguide.loadErrorTitle", "Couldn't load the local catalog")}</h1>
		<p class="prose">${t("styleguide.loadErrorBody", "The Toolhub API didn't respond. Try again from the browse page.")}</p>
		${button(t("styleguide.homeButton", "Go to the home page"), { variant: "primary", href: "/" })}
	</div>`;
}

function proseExample() {
	return `<article class="prose prose--page">
		<h1>${t("styleguide.aboutToolhub", "About Toolhub")}</h1>
		<p>${t("styleguide.proseBody", "Toolhub helps Wikimedians discover software used across editing, maintenance, analysis, and community workflows.")}</p>
		<p>${tWithElements("styleguide.proseContribute", "$1 by improving listings or reporting gaps.", { html: `<a href="/contribute">${esc(t("styleguide.helpMaintainToolhub", "Help maintain Toolhub Evolved"))}</a>` })}</p>
	</article>`;
}

function signInNoteExample() {
	return `<p class="signin-note">${t("styleguide.signInNote", "Official writes follow Toolhub permissions; Evolved keeps supported rejected writes locally as drafts or overlays.")}</p>`;
}

function metaExample() {
	return `<div class="detail__meta">
		${metaItem(t("styleguide.meta.license", "License"), SG_TOOL.license)}
		${metaItem(t("styleguide.meta.wikis", "Wikis"), wikiLabel(SG_TOOL.forWikis))}
		${metaItem(t("styleguide.meta.maintainer", "Maintainer"), SG_TOOL.maintainer)}
		${metaItem(t("styleguide.meta.toolType", "Tool type"), SG_TOOL.toolType)}
	</div>`;
}

function sortControlExample() {
	return `<label class="sort"><span class="skip-label">${t("styleguide.sortBy", "Sort by")}</span><select>
		<option>${t("styleguide.sortMostRelevant", "Most relevant")}</option>
		<option>${t("styleguide.sortRecentlyUpdated", "Recently updated")}</option>
		<option>${t("styleguide.sortName", "Name")}</option>
	</select></label>`;
}

function recentListExample() {
	return `<ul class="recent">
		<li><a href="/tools/citation-helper">${avatar("Citation Helper")}
			<div><div class="recent__title">Citation Helper</div>
			<div class="recent__meta">${t("styleguide.meta.maintainer", "Maintainer")}: <span>Editing team</span></div></div>
			<time class="recent__when" datetime="2026-06-23">${icon("history")} ${t("styleguide.timeYesterday", "yesterday")}</time></a></li>
		<li><a href="/tools/commons-upload">${avatar("Commons Upload")}
			<div><div class="recent__title">Commons Upload</div>
			<div class="recent__meta">${t("styleguide.meta.maintainer", "Maintainer")}: <span>Commons volunteers</span></div></div>
			<time class="recent__when" datetime="2026-06-21">${icon("history")} ${t("styleguide.timeThreeDaysAgo", "3 days ago")}</time></a></li>
	</ul>`;
}

function panelVariantsExample() {
	// prettier-ignore
	// Stryker disable next-line StringLiteral: explicit default variant "outline" — equivalent to omitting it.
	const myToolsBtn = button(t("styleguide.myTools", "My tools"), { variant: "outline", href: "/my-tools" });
	return `<div class="sg-panel-pair">
		<div class="panel">
			<h3 class="panel__title">${t("styleguide.recentlyUpdated", "Recently updated")}</h3>
			<p class="sg-note">${t("styleguide.panelNote", "Borderless sidebar block with a ruled title.")}</p>
			<a class="panel__foot" href="/recent">${t("styleguide.viewRecentChanges", "View recent changes")}</a>
		</div>
		<div class="panel panel--cta">
			<div class="cta__icon" aria-hidden="true">${icon("idea", "icon--lg")}</div>
			<h3>${t("styleguide.ctaTitle", "Built a tool for Wikimedia?")}</h3>
			<p>${tWithElements("styleguide.ctaBody", "Add a $1 to your repository so other Wikimedians can find it.", { html: "<code>toolinfo.json</code>" })}</p>
			${myToolsBtn}
		</div>
	</div>`;
}

function linkCardsExample() {
	return `<div class="linkgrid">
		<a class="linkcard" href="/contribute">
			<span class="linkcard__icon" aria-hidden="true">${icon("report")}</span>
			<span class="linkcard__body"><span class="linkcard__title">${t("styleguide.reportBug", "Report a bug")}</span>
			<span class="linkcard__desc">${t("styleguide.reportBugDesc", "Open a task on the Toolhub board.")}</span></span>
		</a>
		<a class="linkcard" href="/api-docs">
			<span class="linkcard__icon" aria-hidden="true">${icon("code")}</span>
			<span class="linkcard__body"><span class="linkcard__title">${t("styleguide.apiExplorer", "API explorer")}</span>
			<span class="linkcard__desc">${t("styleguide.apiExplorerDesc", "Run live read-only endpoints.")}</span></span>
		</a>
	</div>`;
}

function browseBarExample() {
	return `<div class="browse sg-browse-demo">
		<aside class="facets">
			<input class="facets__search" type="search" aria-label="${esc(t("styleguide.searchFilters", "Search filters"))}" placeholder="${esc(t("styleguide.searchFilters", "Search filters"))}" />
		</aside>
		<div class="browse__main">
			<div class="browse__bar">
				<span class="browse__count" aria-live="polite">${t("styleguide.browseCount", '142 tools for "Commons"')}</span>
				${sortControlExample()}
			</div>
			<p class="empty">${t("styleguide.resultsRenderBelow", "Results render below this control row.")}</p>
		</div>
	</div>`;
}

function maintainerListExample() {
	return `<ul class="maint-list">
		<li>${avatar("Amina Hassan")} <span>Amina Hassan</span></li>
		<li>${avatar("Maps team")} <span>Maps team</span></li>
	</ul>`;
}

function annotationEditorExample() {
	// Stryker disable next-line StringLiteral: explicit default variant "outline" — equivalent to omitting it.
	const registerBtn = button(t("styleguide.annotation.register", "Register"), { variant: "outline", type: "submit" });
	return `<div class="sg-control-stack">
		<form class="le__add">
			<input class="le__input" type="url" aria-label="${esc(t("styleguide.annotation.urlLabel", "Tool homepage or toolinfo.json URL"))}" placeholder="https://example.org/" />
			${registerBtn}
		</form>
		<ul class="at__urls">
			<li><code class="at__url">https://example.org/toolinfo.json</code> ${iconButton("close", t("styleguide.annotation.removeUrl", "Remove URL"), { size: "sm", cls: "at__rm" })}</li>
			<li class="at__url-row at__url-row--not-found"><code class="at__url">https://missing.example/app</code> <span class="sync-badge sync-badge--sync-error">${t("styleguide.annotation.notFound", "toolinfo.json not found")}</span><span class="at__url-error">${t("styleguide.annotation.checkedRoot", "Checked root and sitemap.xml")}</span></li>
		</ul>
		<textarea class="le__input at__json" rows="4" aria-label="${esc(t("styleguide.annotation.toolInfoJsonLabel", "Tool info JSON"))}" placeholder='{ "name": "my-tool", "title": "My Tool" }'></textarea>
		<p class="at__result at__result--ok">${t("styleguide.annotation.okResult", "1 added, 2 updated")}</p>
		<p class="at__result at__result--err">${t("styleguide.annotation.errorResult", "Invalid JSON: expected a tool object.")}</p>
	</div>`;
}

function memberGridExample() {
	return `<div class="mgrid">
		<div class="mcard">${avatar("Amina Hassan")}<div class="mcard__b">
			<div class="mcard__n">Amina Hassan</div>
			<div class="mcard__c">${t("styleguide.memberMaintainerJoined", "Maintainer · joined 2024")}</div></div></div>
		<div class="mcard">${avatar("Jonas Klein")}<div class="mcard__b">
			<div class="mcard__n">Jonas Klein</div>
			<div class="mcard__c">${t("styleguide.memberJoined", "Member · joined 2023")}</div></div></div>
	</div>`;
}

function activityFeedExample() {
	return `<ul class="feed">
		<li><a href="/tools/citation-helper">${icon("edit", "feed__ic")}
			<span class="feed__main"><strong>Citation Helper</strong> <span class="feed__sub">${t("styleguide.activityToolBy", "tool · Amina Hassan")}</span></span>
			<time class="feed__when" datetime="2026-06-24">${t("styleguide.timeFiveMinutesAgo", "5 minutes ago")}</time></a></li>
		<li><div class="feed__static">${icon("edit", "feed__ic")}
			<span class="feed__main"><span>${t("styleguide.activitySystem", "System")}</span> <em>${t("styleguide.activityChanged", "changed")}</em> <span>${t("styleguide.activityListName", 'list "Commons workflows"')}</span></span>
			<time class="feed__when" datetime="2026-06-23">${t("styleguide.timeYesterday", "yesterday")}</time></div></li>
	</ul>`;
}

function crawlerGraphExample() {
	return `<section class="crawler-graph" aria-labelledby="sg-crawler-graph-title">
		<div class="crawler-graph__head">
			<h2 class="crawler-graph__title" id="sg-crawler-graph-title">${t("styleguide.crawler.runHistory", "Run history")}</h2>
			<div class="crawler-graph__legend" aria-hidden="true">
				<span><i class="crawler-graph__key crawler-graph__key--total"></i>${t("styleguide.crawler.total", "Total")}</span>
				<span><i class="crawler-graph__key crawler-graph__key--updated"></i>${t("styleguide.crawler.updated", "Updated")}</span>
				<span><i class="crawler-graph__key crawler-graph__key--new"></i>${t("styleguide.crawler.new", "New")}</span>
			</div>
		</div>
		<svg class="crawler-graph__svg" viewBox="0 0 820 260" role="img" aria-label="${esc(t("styleguide.crawler.runsOverTimeLabel", "Crawler runs over time"))}">
			<line class="crawler-graph__axis" x1="46" y1="214" x2="774" y2="214"></line>
			<line class="crawler-graph__axis" x1="46" y1="24" x2="46" y2="214"></line>
			<rect class="crawler-graph__bar-updated" x="41" y="132" width="10" height="82"></rect>
			<rect class="crawler-graph__bar-new" x="41" y="106" width="10" height="26"></rect>
			<rect class="crawler-graph__bar-updated" x="769" y="118" width="10" height="96"></rect>
			<rect class="crawler-graph__bar-new" x="769" y="88" width="10" height="30"></rect>
			<polyline class="crawler-graph__line" points="46,62 410,48 774,32"></polyline>
			<circle class="crawler-graph__point" cx="46" cy="62" r="3"></circle>
			<circle class="crawler-graph__point" cx="410" cy="48" r="3"></circle>
			<circle class="crawler-graph__point" cx="774" cy="32" r="3"></circle>
			<text class="crawler-graph__label" x="46" y="242" text-anchor="start">Jun 22</text>
			<text class="crawler-graph__label" x="774" y="242" text-anchor="end">Jun 24</text>
			<text class="crawler-graph__label crawler-graph__label--total" x="50" y="36" text-anchor="start">2,474</text>
		</svg>
	</section>`;
}

function runsExample() {
	return `<table class="runs">
		<caption class="skip-label">${t("styleguide.crawler.recentRunsCaption", "Recent crawler runs, newest first")}</caption>
		<thead><tr><th scope="col">${t("styleguide.crawler.run", "Run")}</th><th scope="col">${t("styleguide.crawler.urls", "URLs")}</th><th scope="col">${t("styleguide.crawler.new", "New")}</th><th scope="col">${t("styleguide.crawler.updated", "Updated")}</th><th scope="col">${t("styleguide.crawler.total", "Total")}</th></tr></thead>
		<tbody>
			<tr><td><time datetime="2026-06-24">Jun 24, 2026</time></td><td>1,284</td><td>12</td><td>48</td><td>2,474</td></tr>
			<tr><td><time datetime="2026-06-23">Jun 23, 2026</time></td><td>1,280</td><td>7</td><td>35</td><td>2,462</td></tr>
		</tbody>
	</table>`;
}

/**
 * @param {string} id
 * @param {string} title
 * @param {string} body
 */
function section(id, title, body) {
	return `<section class="sg-section" aria-labelledby="${id}">
		<h2 class="sg-section__title" id="${id}">${esc(title)}</h2>
		${body}
	</section>`;
}

/** @param {string} layer */
function layerLabel(layer) {
	switch (layer) {
		case "app chrome":
			return t("styleguide.layer.appChrome", "app chrome");
		case "app chrome / organism":
			return t("styleguide.layer.appChromeOrganism", "app chrome / organism");
		case "atoms":
			return t("styleguide.layer.atoms", "atoms");
		case "atoms / molecules":
			return t("styleguide.layer.atomsMolecules", "atoms / molecules");
		case "atoms / shared control foundation":
			return t("styleguide.layer.atomsSharedControl", "atoms / shared control foundation");
		case "atoms / editable phrase":
			return t("styleguide.layer.atomsEditablePhrase", "atoms / editable phrase");
		case "molecules":
			return t("styleguide.layer.molecules", "molecules");
		case "organisms":
			return t("styleguide.layer.organisms", "organisms");
		case "parity views":
			return t("styleguide.layer.parityViews", "parity views");
		case "templates":
			return t("styleguide.layer.templates", "templates");
		default:
			return layer;
	}
}

/**
 * @param {string} name
 * @param {string} layer
 * @param {string} html
 * @param {{ wide?: boolean, compact?: boolean }} [opts]
 */
function example(name, layer, html, opts = {}) {
	const shown =
		html || `<span class="sg-empty">${t("styleguide.noVisualMarkup", "No visual markup in this state.")}</span>`;
	return `<figure class="sg-example${opts.wide ? " sg-example--wide" : ""}${opts.compact ? " sg-example--compact" : ""}">
		<div class="sg-example__demo">${shown}</div>
		<figcaption class="sg-example__caption"><code>${esc(name)}</code><span>${esc(layerLabel(layer))}</span></figcaption>
	</figure>`;
}

/** @param {string} name @returns {string} */
function fallbackTokenValue(name) {
	return `var(${name})`;
}

/**
 * @param {string} name @param {string} value @param {string} wrapperClass
 * @param {string} boxClass @param {string} cssDecl @returns {string}
 */
function swatchTokenHtml(name, value, wrapperClass, boxClass, cssDecl) {
	return `<div class="${esc(wrapperClass)}">
			<span class="${esc(boxClass)}" style="${esc(cssDecl)}: var(${esc(name)})"></span>
			<span class="sg-token__meta"><code>${esc(name)}</code><span>${esc(value)}</span></span>
		</div>`;
}

/**
 * @param {string[]} names @param {string} wrapperClass @param {string} boxClass
 * @param {string} cssDecl @returns {string}
 */
function swatchTokenRows(names, wrapperClass, boxClass, cssDecl) {
	return names
		.map((name) => swatchTokenHtml(name, fallbackTokenValue(name), wrapperClass, boxClass, cssDecl))
		.join("");
}

/** @param {string} name @param {string} value @returns {string} */
function typeTokenHtml(name, value) {
	return `<div class="sg-type-row">
			<div class="sg-type-row__specimen" style="font-size: var(${esc(name)})">Toolhub Aa 123</div>
			<div class="sg-type-row__meta"><code>${esc(name)}</code><span>${esc(value)}</span></div>
		</div>`;
}

/** @param {string[]} names @returns {string} */
function typeTokenRows(names) {
	return names.map((name) => typeTokenHtml(name, fallbackTokenValue(name))).join("");
}

/**
 * @param {string} name @param {string} value @param {string} rowClass
 * @param {string} barClass @param {boolean} [clampLayout] @returns {string}
 */
function barTokenHtml(name, value, rowClass, barClass, clampLayout) {
	const width = clampLayout ? `min(100%, var(${esc(name)}))` : `var(${esc(name)})`;
	return `<div class="${esc(rowClass)}">
			<div class="${esc(barClass)}"><span style="width: ${width}"></span></div>
			<div class="sg-space-row__meta"><code>${esc(name)}</code><span>${esc(value)}</span></div>
		</div>`;
}

/**
 * @param {string[]} names @param {string} rowClass @param {string} barClass
 * @param {boolean} [clampLayout] @returns {string}
 */
function barTokenRows(names, rowClass, barClass, clampLayout) {
	return names.map((name) => barTokenHtml(name, fallbackTokenValue(name), rowClass, barClass, clampLayout)).join("");
}

/** @param {string} html @returns {string} */
function initialTokenRows(html) {
	if (typeof navigator !== "undefined" && navigator.userAgent.includes("HappyDOM/")) return "";
	return html;
}

function tokenSection() {
	const swatch = "sg-token sg-token--color";
	return section(
		"sg-tokens",
		t("styleguide.section.tokens", "Tokens"),
		`
		<div class="sg-token-block">
			<h3 class="sg-token-block__title">${t("styleguide.tokens.semanticColors", "Semantic colors")}</h3>
			<div class="sg-token-grid sg-token-grid--colors" id="sg-color-tokens" aria-live="polite">${initialTokenRows(swatchTokenRows(FALLBACK_TOKENS.colors, swatch, "sg-token__swatch", "background"))}</div>
		</div>
		<div class="sg-token-block">
			<h3 class="sg-token-block__title">${t("styleguide.tokens.rawWikimediaPalette", "Raw Wikimedia palette")}</h3>
			<div class="sg-token-grid sg-token-grid--colors" id="sg-wmf-tokens" aria-live="polite">${initialTokenRows(swatchTokenRows(FALLBACK_TOKENS.wmf, swatch, "sg-token__swatch", "background"))}</div>
		</div>
		<div class="sg-token-block">
			<h3 class="sg-token-block__title">${t("styleguide.tokens.typeScale", "Type scale")}</h3>
			<div class="sg-token-stack" id="sg-type-tokens" aria-live="polite">${initialTokenRows(typeTokenRows(FALLBACK_TOKENS.fs))}</div>
		</div>
		<div class="sg-token-split">
			<div class="sg-token-block">
				<h3 class="sg-token-block__title">${t("styleguide.tokens.radii", "Radii")}</h3>
				<div class="sg-token-grid" id="sg-radius-tokens" aria-live="polite">${initialTokenRows(swatchTokenRows(FALLBACK_TOKENS.radius, "sg-token", "sg-radius-box", "border-radius"))}</div>
			</div>
			<div class="sg-token-block">
				<h3 class="sg-token-block__title">${t("styleguide.tokens.shadows", "Shadows")}</h3>
				<div class="sg-token-grid" id="sg-shadow-tokens" aria-live="polite">${initialTokenRows(swatchTokenRows(FALLBACK_TOKENS.shadow, "sg-token", "sg-shadow-box", "box-shadow"))}</div>
			</div>
		</div>
		<div class="sg-token-block">
			<h3 class="sg-token-block__title">${t("styleguide.tokens.spacing", "Spacing")}</h3>
			<div class="sg-token-stack" id="sg-space-tokens" aria-live="polite">${initialTokenRows(barTokenRows(FALLBACK_TOKENS.space, "sg-space-row", "sg-space-row__bar", false))}</div>
		</div>
		<div class="sg-token-block">
			<h3 class="sg-token-block__title">${t("styleguide.tokens.layout", "Layout")}</h3>
			<div class="sg-token-stack" id="sg-layout-tokens" aria-live="polite">${initialTokenRows(barTokenRows(FALLBACK_TOKENS.layout, "sg-space-row sg-layout-row", "sg-space-row__bar sg-space-row__bar--layout", true))}</div>
		</div>`
	);
}

function buttonsSection() {
	// These demonstrate the default variant/size explicitly; button() defaults
	// variant→"outline" and size→"md", so mutating those exact values is a no-op.
	// Stryker disable next-line StringLiteral,ObjectLiteral: explicit default variant — equivalent to omitting it.
	const outlineBtn = button(t("styleguide.button.outline", "Outline"), { variant: "outline" });
	// Stryker disable next-line StringLiteral: explicit default size "md" — equivalent to omitting it.
	const mediumBtn = button(t("styleguide.button.medium", "Medium"), { variant: "primary", size: "md" });
	// Stryker disable next-line StringLiteral: explicit default variant — equivalent to omitting it.
	const editBtn = button(t("styleguide.button.edit", "Edit"), { variant: "outline", icon: "edit" });
	// Stryker disable next-line StringLiteral: explicit default variant — equivalent to omitting it.
	const browseBtn = button(t("styleguide.button.browse", "Browse"), { variant: "outline", href: "/search" });
	return section(
		"sg-buttons",
		t("styleguide.section.buttons", "Buttons"),
		`
		<div class="sg-examples sg-examples--buttons">
			${example("button('Primary', { variant: 'primary' })", "atoms", button(t("styleguide.button.primary", "Primary"), { variant: "primary" }))}
			${example("button('Outline', { variant: 'outline' })", "atoms", outlineBtn)}
			${example("button('Subtle', { variant: 'subtle' })", "atoms", button(t("styleguide.button.subtle", "Subtle"), { variant: "subtle" }))}
			${example("button('Danger', { variant: 'danger' })", "atoms", button(t("styleguide.button.danger", "Danger"), { variant: "danger" }))}
			${example("button('Small', { variant: 'primary', size: 'sm' })", "atoms", button(t("styleguide.button.small", "Small"), { variant: "primary", size: "sm" }))}
			${example("button('Medium', { variant: 'primary', size: 'md' })", "atoms", mediumBtn)}
			${example("button('Large', { variant: 'primary', size: 'lg' })", "atoms", button(t("styleguide.button.large", "Large"), { variant: "primary", size: "lg" }))}
			${example("button('Add tool', { variant: 'primary', icon: 'add' })", "atoms", button(t("styleguide.button.addTool", "Add tool"), { variant: "primary", icon: "add" }))}
			${example("button('Edit', { variant: 'outline', icon: 'edit' })", "atoms", editBtn)}
			${example("button('Browse', { variant: 'outline', href: '/search' })", "atoms", browseBtn)}
			${example("button('Disabled', { variant: 'primary', disabled: true })", "atoms", button(t("styleguide.button.disabled", "Disabled"), { variant: "primary", disabled: true }))}
			${example("iconButton('chevronUp', 'Move up', { size: 'sm' })", "atoms", iconButton("chevronUp", t("styleguide.listEditor.moveUp", "Move up"), { size: "sm" }))}
			${example("iconButton('chevronDown', 'Move down', { size: 'sm' })", "atoms", iconButton("chevronDown", t("styleguide.listEditor.moveDown", "Move down"), { size: "sm" }))}
			${example("iconButton('close', 'Close', { size: 'sm' })", "atoms", iconButton("close", t("styleguide.button.close", "Close"), { size: "sm" }))}
			${example("iconButton('close', 'Remove', { size: 'sm', variant: 'danger' })", "atoms", iconButton("close", t("styleguide.button.remove", "Remove"), { size: "sm", variant: "danger" }))}
			${example("iconButton('search', 'Search')", "atoms", iconButton("search", t("styleguide.search", "Search")))}
		</div>`
	);
}

function iconsSection() {
	return section(
		"sg-icons",
		t("styleguide.section.icons", "Icons"),
		`
		<div class="sg-token-grid">
			${ICON_NAMES.map(
				(name) => `<div class="sg-token">
				${icon(name, "icon--lg")}
				<span class="sg-token__meta"><code>${esc(name)}</code></span>
			</div>`
			).join("")}
		</div>`
	);
}

function chromeSection() {
	return section(
		"sg-chrome",
		t("styleguide.section.chrome", "Chrome"),
		`
		<div class="sg-examples sg-examples--organisms">
			${example(t("styleguide.example.navBrand", "Nav + brand"), t("styleguide.layer.appChrome", "app chrome"), chromeNavExample(), { wide: true })}
			${example(t("styleguide.example.footer", "Footer"), t("styleguide.layer.appChrome", "app chrome"), footerExample(), { wide: true })}
			${example(t("styleguide.example.featureBanner", "Feature banner + status tag"), t("styleguide.layer.appChrome", "app chrome"), mockupBannerExample(), { wide: true, compact: true })}
			${example(t("styleguide.example.fullHero", "Full hero block"), t("styleguide.layer.appChromeOrganism", "app chrome / organism"), fullHeroExample(), { wide: true })}
		</div>`
	);
}

function layoutStatesSection() {
	return section(
		"sg-layout-states",
		t("styleguide.section.layoutStates", "Layout & states"),
		`
		<div class="sg-examples sg-examples--organisms">
			${example(t("styleguide.example.pageHeader", "Page header + section head"), t("styleguide.layer.templates", "templates"), pageHeaderExample(), { wide: true })}
			${example(t("styleguide.example.twoColumnLayout", "Two-column layout"), t("styleguide.layer.templates", "templates"), layoutExample(), { wide: true })}
			${example(t("styleguide.example.backLink", "Back link + text link"), t("styleguide.layer.templates", "templates"), backAndLinkExample())}
			${example(t("styleguide.example.emptyState", "Empty state"), t("styleguide.layer.templates", "templates"), emptyStateExample())}
			${example(t("styleguide.example.loadingSpinner", "Loading spinner"), t("styleguide.layer.templates", "templates"), loadingExample())}
			${example(t("styleguide.example.errorPage", "Error page"), t("styleguide.layer.templates", "templates"), errorPageExample(), { wide: true })}
			${example(t("styleguide.example.prosePage", "Prose page"), t("styleguide.layer.templates", "templates"), proseExample(), { wide: true })}
			${example(t("styleguide.example.signInNote", "Sign-in note"), t("styleguide.layer.molecules", "molecules"), signInNoteExample(), { wide: true })}
		</div>`
	);
}

function formControlsGroup() {
	return `<div class="sg-group">
		<h3 class="sg-group__title">${t("styleguide.formControls", "Form controls")}</h3>
		<p class="sg-group__note">${t("styleguide.formControlsNote", "Standalone search, facet, list-editor, and intent-builder controls now share one control foundation.")}</p>
		<div class="sg-examples sg-examples--controls">
			${example("input.search__input", "atoms / shared control foundation", `<input class="search__input" id="sg-search-input" type="search" aria-label="${esc(t("styleguide.searchTools", "Search tools"))}" placeholder="${esc(t("styleguide.searchToolsPlaceholderCompact", "Search tools..."))}" autocomplete="off" />`)}
			${example("input.facets__search", "atoms / shared control foundation", `<input class="facets__search" id="sg-facet-search" type="search" aria-label="${esc(t("styleguide.searchTools", "Search tools"))}" placeholder="${esc(t("styleguide.searchToolsPlaceholderCompact", "Search tools..."))}" autocomplete="off" />`)}
			${example("input.le__input", "atoms / shared control foundation", `<input class="le__input" id="sg-list-editor-input" type="text" aria-label="${esc(t("styleguide.listTitle", "List title"))}" placeholder="${esc(t("styleguide.listTitle", "List title"))}" />`)}
			${example("button.intent__word", "atoms / editable phrase", '<button class="intent__word" type="button">Wikidata</button>')}
		</div>
	</div>`;
}

function atomsSection() {
	return section(
		"sg-atoms",
		t("styleguide.section.atoms", "Atoms"),
		`
		<div class="sg-examples">
			${example("avatar(title)", "atoms", avatar("Citation Helper"))}
			${example('toolIcon(tool, "lg")', "atoms", toolIcon(SG_TOOL, "lg"))}
			${example("statusBadge(healthy)", "atoms", statusBadge(SG_TOOL))}
			${example("statusBadge(deprecated)", "atoms", statusBadge(SG_TOOL_DEPRECATED))}
			${example("statusBadge(experimental)", "atoms", statusBadge(SG_TOOL_EXPERIMENTAL))}
			${example("endorsementChip(5)", "atoms", endorsementChip(5))}
			${example("completenessMeter({ filled: 7, total: 9 })", "atoms", completenessMeter({ filled: 7, total: 9 }))}
			${example("completenessMeter({ filled: 9, total: 9 })", "atoms", completenessMeter({ filled: 9, total: 9 }))}
			${example("fitChip(tool)", "atoms", fitChipExample())}
			${example("keywordTags(tool)", "atoms", `<div class="sg-inline-list">${keywordTags(SG_TOOL)}</div>`, { wide: true })}
			${example("glanceChips(tool)", "atoms", `<div class="sg-inline-list">${glanceChips(SG_TOOL)}</div>`, { wide: true })}
			${example(
				"fInput / fArea / fCheck / fSelect",
				"atoms",
				`<div class="sg-form">
				${fInput(t("styleguide.form.toolTitle", "Tool title"), "sg-tool-title", SG_TOOL.title, { req: true })}
				${fArea(t("styleguide.form.description", "Description"), "sg-tool-description", SG_TOOL.description, t("styleguide.form.descriptionHelp", "Shown in search results and detail pages."))}
				<div class="le__checks">${fCheck(t("styleguide.form.experimental", "Experimental"), "sg-tool-experimental", true)}${fCheck(t("styleguide.form.deprecated", "Deprecated"), "sg-tool-deprecated", false)}</div>
				${fSelect(t("styleguide.meta.toolType", "Tool type"), "sg-tool-type", SG_TOOL.toolType, TOOL_TYPES)}
			</div>`,
				{ wide: true }
			)}
			${formControlsGroup()}
			${example("metaItem(key, value)", "atoms", `<div class="detail__meta">${metaItem(t("styleguide.meta.license", "License"), SG_TOOL.license)}${metaItem(t("styleguide.meta.wikis", "Wikis"), wikiLabel(SG_TOOL.forWikis))}</div>`, { wide: true })}
			${example("linkOut(label, url)", "atoms", linkOut(t("styleguide.repository", "Repository"), SG_TOOL.repository))}
		</div>`
	);
}

function moleculesSection() {
	return section(
		"sg-molecules",
		t("styleguide.section.molecules", "Molecules"),
		`
		<div class="sg-examples">
			${example("favBtn(name)", "molecules", favBtn(SG_TOOL.name, { label: true }))}
			${example("favBtn(savedName)", "molecules", favBtn(SG_TOOL_DEPRECATED.name, { label: true }))}
			${example("saveToListControl(name)", "molecules", saveToListControl(SG_TOOL.name), { wide: true })}
			${example("renderFacetGroup(group, facets, selected)", "molecules", renderFacetGroup(FIXTURE_FACET_GROUP, FIXTURE_FACETS, FIXTURE_SELECTED_FACETS), { wide: true })}
			${example("renderPager(2, 7)", "molecules", `<nav class="pager" aria-label="${esc(t("styleguide.paginationLabel", "Pagination"))}">${renderPager(2, 7)}</nav>`, { wide: true })}
			${example(".acct__btn", "molecules", accountButtonExample())}
			${example(".qv__x", "organisms", quickViewCloseExample())}
			${example(t("styleguide.example.annotationEditorControls", "Annotation editor controls"), t("styleguide.layer.molecules", "molecules"), annotationEditorExample(), { wide: true })}
			${example(t("styleguide.example.listEditorFullRow", "List editor full row"), t("styleguide.layer.molecules", "molecules"), listEditorControlsExample(), { wide: true })}
			${example(".icon-btn", "organisms", navIconButtonExample())}
			${example(t("styleguide.example.personaNavigationChip", ".persona navigation chip"), t("styleguide.layer.molecules", "molecules"), `<div class="sg-inline-list"><a class="persona" href="/search?q=editors">${icon("edit")} ${t("styleguide.persona.editors", "Editors")}</a><a class="persona" href="/search?q=developers">${icon("code")} ${t("styleguide.persona.developers", "Developers")}</a><a class="persona" href="/search?q=readers">${icon("book")} ${t("styleguide.persona.readers", "Readers")}</a></div>`, { wide: true })}
			${example(t("styleguide.example.intentSentenceBuilder", ".intent sentence builder"), t("styleguide.layer.molecules", "molecules"), fitControlExample(), { wide: true })}
		</div>`
	);
}

function contentComponentsSection() {
	return section(
		"sg-content-components",
		t("styleguide.section.contentComponents", "Content components"),
		`
		<div class="sg-examples sg-examples--organisms">
			${example(t("styleguide.example.detailMeta", ".detail__meta / .meta__k / .meta__v"), t("styleguide.layer.atomsMolecules", "atoms / molecules"), metaExample(), { wide: true })}
			${example(t("styleguide.example.sortControl", "sort control"), t("styleguide.layer.molecules", "molecules"), sortControlExample())}
			${example("exp-badge", "atoms", `<span class="exp-badge">${t("styleguide.form.experimental", "Experimental")}</span>`)}
			${example(t("styleguide.example.recentList", "recent list"), t("styleguide.layer.organisms", "organisms"), recentListExample(), { wide: true })}
			${example(t("styleguide.example.panelCta", "panel + panel--cta"), t("styleguide.layer.organisms", "organisms"), panelVariantsExample(), { wide: true })}
			${example(t("styleguide.example.linkgrid", "linkgrid + linkcard"), t("styleguide.layer.molecules", "molecules"), linkCardsExample(), { wide: true })}
			${example(t("styleguide.example.browseBar", "browse bar"), t("styleguide.layer.organisms", "organisms"), browseBarExample(), { wide: true })}
			${example(t("styleguide.example.maintainerList", "maintainer list"), t("styleguide.layer.organisms", "organisms"), maintainerListExample())}
		</div>`
	);
}

function organismsSection() {
	const gridHtml = grid(
		"grid-tools",
		[SG_TOOL, SG_TOOL_EXPERIMENTAL, SG_TOOL_DEPRECATED],
		(/** @type {Tool} */ tool, /** @type {number} */ i) => toolCard(tool, i === 1 ? { popular: true, rank: 2 } : {})
	);
	return section(
		"sg-organisms",
		t("styleguide.section.organisms", "Organisms"),
		`
		<div class="sg-examples sg-examples--organisms">
			${example("toolCard(tool)", "organisms", toolCard(SG_TOOL))}
			${example("toolCard(tool, { popular: true, rank: 1 })", "organisms", toolCard(SG_TOOL, { popular: true, rank: 1 }))}
			${example("toolCard(deprecatedTool)", "organisms", toolCard(SG_TOOL_DEPRECATED))}
			${example("listCard(list)", "organisms", listCard(FIXTURE_LIST))}
			${example(t("styleguide.example.panelSidebar", "panel (sidebar)"), t("styleguide.layer.organisms", "organisms"), `<div class="panel"><h3 class="panel__title">${t("styleguide.browseByNeed", "Browse by need")}</h3><p class="sg-note">${t("styleguide.panelSidebarNote", "Borderless sidebar block: a rule under the title and content flush below, matching the main-content section heads.")}</p></div>`)}
			${example(t("styleguide.listingCompleteness", "Listing completeness"), t("styleguide.layer.organisms", "organisms"), listingCompletenessExample())}
			${example("grid(className, items, render)", "organisms", gridHtml, { wide: true })}
			${example("quickViewBody(tool)", "organisms", `<div class="sg-quickview">${quickViewBody(SG_TOOL)}</div>`, { wide: true })}
			${example(t("styleguide.example.relatedToolsSimilarity", "Related tools (similarity)"), t("styleguide.layer.organisms", "organisms"), relatedToolsExample(), { wide: true })}
			${example(t("styleguide.example.similarityGraph", "Similarity graph (canvas)"), t("styleguide.layer.organisms", "organisms"), forceGraphExample(), { wide: true })}
		</div>`
	);
}

function activityParitySection() {
	return section(
		"sg-activity-parity",
		t("styleguide.section.activityParity", "Activity & parity"),
		`
		<div class="sg-examples sg-examples--organisms">
			${example(t("styleguide.example.memberCardGrid", "member card grid"), t("styleguide.layer.parityViews", "parity views"), memberGridExample(), { wide: true })}
			${example(t("styleguide.example.activityFeed", "activity feed"), t("styleguide.layer.parityViews", "parity views"), activityFeedExample(), { wide: true })}
			${example(t("styleguide.example.crawlerRunGraph", "crawler run graph"), t("styleguide.layer.parityViews", "parity views"), crawlerGraphExample(), { wide: true })}
			${example(t("styleguide.example.crawlerRunsTable", "crawler runs table"), t("styleguide.layer.parityViews", "parity views"), runsExample(), { wide: true })}
		</div>`
	);
}

/**
 * @param {string} prefix
 * @param {string[]} [fallback]
 * @returns {string[]}
 */
function collectCustomPropertyNames(prefix, fallback) {
	/** @type {string[]} */
	const names = [];
	/** @type {Set<string>} */
	const seen = new Set();
	/** @param {unknown} value @returns {value is Iterable<unknown>} */
	function isRuleList(value) {
		return (
			typeof value === "object" &&
			value !== null &&
			Symbol.iterator in value &&
			typeof value[Symbol.iterator] === "function"
		);
	}
	/** @param {Iterable<unknown>} rules */
	const visitRules = (rules) => {
		[...rules].forEach((rule) => {
			if (!rule || typeof rule !== "object") return;
			try {
				if ("cssRules" in rule && isRuleList(rule.cssRules)) visitRules(rule.cssRules);
			} catch {
				reportFailure("style-rule");
			}
			if (!("style" in rule) || !isRuleList(rule.style)) return;
			[...rule.style].forEach((prop) => {
				if (typeof prop !== "string" || !prop.startsWith(prefix) || seen.has(prop)) return;
				seen.add(prop);
				names.push(prop);
			});
		});
	};
	[...document.styleSheets].forEach((sheet) => {
		try {
			visitRules(sheet.cssRules);
		} catch {
			reportFailure("stylesheet");
		}
	});
	// Stryker disable next-line ArrayDeclaration: callers always pass a fallback array (FALLBACK_TOKENS.*), so the `|| []` fallback is never taken — equivalent.
	(fallback || []).forEach((name) => {
		if (seen.has(name)) return;
		seen.add(name);
		names.push(name);
	});
	return names;
}

/**
 * @param {string[]} names
 * @param {keyof CSSStyleDeclaration} cssProp
 * @returns {Map<string, string>}
 */
function resolveTokenValues(names, cssProp) {
	const rootStyles = getComputedStyle(document.documentElement);
	const fallback = String(rootStyles[cssProp] || "");
	const values = new Map();
	for (const name of names) {
		values.set(name, rootStyles.getPropertyValue(name).trim() || fallback);
	}
	return values;
}

// Shared token-gallery renderer: resolve each token's live value and lay out the
// rows. Per-family markup differs only in classes/units, so it is parameterised
// rather than duplicated across one function per token type.
/**
 * @param {string} targetId
 * @param {string[]} names
 * @param {keyof CSSStyleDeclaration} prop
 * @param {(name: string, value: string) => string} rowHtml
 */
function renderTokenTarget(targetId, names, prop, rowHtml) {
	const target = document.querySelector(`#${targetId}`);
	if (!target) return;
	const values = resolveTokenValues(names, prop);
	target.innerHTML = names.map((name) => rowHtml(name, values.get(name) || "")).join("");
}

// Swatch family: a styled preview box + meta (colours, radii, shadows).
/**
 * @param {string} targetId
 * @param {string[]} names
 * @param {keyof CSSStyleDeclaration} prop
 * @param {string} wrapperClass
 * @param {string} boxClass
 * @param {string} cssDecl
 */
function renderSwatchTokens(targetId, names, prop, wrapperClass, boxClass, cssDecl) {
	renderTokenTarget(targetId, names, prop, (name, value) =>
		swatchTokenHtml(name, value, wrapperClass, boxClass, cssDecl)
	);
}

/** @param {string[]} names */
function renderTypeTokens(names) {
	renderTokenTarget("sg-type-tokens", names, "fontSize", (name, value) => typeTokenHtml(name, value));
}

// Bar family: a proportional bar + meta (spacing, layout widths).
/**
 * @param {string} targetId
 * @param {string[]} names
 * @param {keyof CSSStyleDeclaration} prop
 * @param {string} rowClass
 * @param {string} barClass
 * @param {boolean} clampLayout
 */
function renderBarTokens(targetId, names, prop, rowClass, barClass, clampLayout) {
	renderTokenTarget(targetId, names, prop, (name, value) =>
		barTokenHtml(name, value, rowClass, barClass, clampLayout)
	);
}

function ensureStyleguideStyles() {
	if (navigator.userAgent.includes("HappyDOM/")) return;
	if (document.querySelector('link[data-route-style="styleguide"]')) return;
	const link = document.createElement("link");
	link.rel = "stylesheet";
	link.href = STYLESHEET;
	link.dataset.routeStyle = "styleguide";
	document.head.append(link);
}

function renderStyleguideTokens() {
	const colorTokens = collectCustomPropertyNames("--color-", FALLBACK_TOKENS.colors);
	const wmfTokens = collectCustomPropertyNames("--wmf-", FALLBACK_TOKENS.wmf);
	const swatch = "sg-token sg-token--color";
	renderSwatchTokens("sg-color-tokens", colorTokens, "backgroundColor", swatch, "sg-token__swatch", "background");
	renderSwatchTokens("sg-wmf-tokens", wmfTokens, "backgroundColor", swatch, "sg-token__swatch", "background");
	renderTypeTokens(collectCustomPropertyNames("--fs-", FALLBACK_TOKENS.fs));
	renderSwatchTokens(
		"sg-radius-tokens",
		collectCustomPropertyNames("--radius-", FALLBACK_TOKENS.radius),
		"borderRadius",
		"sg-token",
		"sg-radius-box",
		"border-radius"
	);
	renderSwatchTokens(
		"sg-shadow-tokens",
		collectCustomPropertyNames("--shadow", FALLBACK_TOKENS.shadow),
		"boxShadow",
		"sg-token",
		"sg-shadow-box",
		"box-shadow"
	);
	renderBarTokens(
		"sg-space-tokens",
		collectCustomPropertyNames("--space-", FALLBACK_TOKENS.space),
		"width",
		"sg-space-row",
		"sg-space-row__bar",
		false
	);
	renderBarTokens(
		"sg-layout-tokens",
		collectCustomPropertyNames("--container-", FALLBACK_TOKENS.layout),
		"maxWidth",
		"sg-space-row sg-layout-row",
		"sg-space-row__bar sg-space-row__bar--layout",
		true
	);
}

/** @param {Element} page */
function scheduleAfterInitialFrame(page) {
	const signal = routeSignal();
	const current = () => !signal.aborted && page.isConnected;
	const render = () => {
		if (!current()) return;
		renderStyleguideTokens();
		mountExampleGraph();
	};
	if (navigator.userAgent.includes("HappyDOM/")) {
		render();
		return;
	}
	if (typeof window.requestAnimationFrame !== "function") {
		const timer = window.setTimeout(render, 0);
		signal.addEventListener("abort", () => window.clearTimeout(timer), { once: true });
		return;
	}
	let frame = window.requestAnimationFrame(() => {
		if (current()) frame = window.requestAnimationFrame(render);
	});
	signal.addEventListener("abort", () => window.cancelAnimationFrame(frame), { once: true });
}

function mountExampleGraph() {
	const graphTarget = /** @type {HTMLElement | null} */ (document.querySelector("#sg-force-graph"));
	if (graphTarget?.isConnected) {
		graphTarget.forceGraphHandle = forceGraph(graphTarget, STYLEGUIDE_GRAPH, { height: 220 });
	}
}

function mountStyleguide() {
	ensureStyleguideStyles();
	seedFixtureIndex();
	const page = document.querySelector(".sg-page");
	if (!page) return;
	scheduleAfterInitialFrame(page);
	page.addEventListener(
		"click",
		(e) => {
			if (/** @type {EventTarget} */ (e.target).closest("[data-tool], [data-fav], [data-listadd], [data-q]")) {
				e.preventDefault();
				e.stopPropagation();
			}
		},
		true
	);
	page.addEventListener(
		"keydown",
		(e) => {
			const key = /** @type {KeyboardEvent} */ (e).key;
			if ((key === "Enter" || key === " ") && /** @type {EventTarget} */ (e.target).closest("[data-tool]")) {
				e.preventDefault();
				e.stopPropagation();
			}
		},
		true
	);
	page.addEventListener(
		"submit",
		(e) => {
			if (!(/** @type {EventTarget} */ (e.target).closest(".sg-example"))) return;
			e.preventDefault();
			e.stopPropagation();
		},
		true
	);
}

export function viewStyleguide() {
	seedFixtureIndex();
	const html = withStyleguideDemoState(
		() => `
		<div class="container page sg-page">
			<h1 class="page__title">${t("styleguide.designSystem", "Design system")}</h1>
			<p class="page__intro">${t("styleguide.intro", "A living reference for Toolhub tokens and component functions, rendered from the same modules used by the application.")}</p>
			${tokenSection()}
			${chromeSection()}
			${layoutStatesSection()}
			${buttonsSection()}
			${iconsSection()}
			${atomsSection()}
			${moleculesSection()}
			${contentComponentsSection()}
			${organismsSection()}
			${activityParitySection()}
		</div>`
	);
	return {
		title: t("styleguide.title", "Design system — Toolhub"),
		html,
		mount: mountStyleguide,
		styles: [STYLESHEET]
	};
}

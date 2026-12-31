// SPDX-License-Identifier: GPL-3.0-or-later
import { routeSignal } from "./route-signal.js";
import { reportFailure, runTask } from "../lib/core/failures.js";
import { isJsonRecord } from "../lib/core/json.js";
import { $, $$, $input, dirAttrs, esc, textAttrs } from "../lib/core/dom.js";
import {
	homeContext,
	cachedOwnTools,
	ownToolsForHome,
	featuredLists,
	homeSnapshot,
	homeSections,
	homeReplica
} from "../lib/core/home-data.js";
import { t, tWithElements, updatedTimeTag } from "../lib/core/i18n.js";
import { cachedCanonicalTools, getToolsByName } from "../lib/core/api.js";
import {
	attachEndorsements,
	attachEvolvedSummaries,
	EVOLVED_SUMMARY_GRACE_MS,
	getUserContext,
	rankFitsFirst,
	seedEvolvedSummaries,
	seedListMemberships,
	setUserContext,
	wikiMatches
} from "../lib/core/signals.js";
import { navigateTo, NEEDS, PERSONAS, toolHref } from "../lib/core/routing.js";
import { signedIn } from "../lib/core/session.js";
import { favNames } from "../lib/core/store.js";
import { avatar } from "../lib/atoms/avatar.js";
import { button } from "../lib/atoms/button.js";
import { icon } from "../lib/atoms/icon.js";
import { cardGridSkeleton } from "../lib/molecules/skeleton.js";
import { grid, pagedGrid } from "../lib/organisms/grid.js";
import { listCard } from "../lib/organisms/list-card.js";
import { toolGrid } from "../lib/organisms/tool-card.js";

// The intent menus close on an outside click / Escape via document-level
// listeners. They are registered in mount(), so without cleanup each revisit to
// home would add another pair onto `document`. Keep the live pair here and
// remove it before re-registering, so at most one pair is ever attached.
/** @type {((e: MouseEvent) => void) | null} */
let intentDocClick = null;
/** @type {((e: KeyboardEvent) => void) | null} */
let intentDocKeydown = null;

function cleanupIntentListeners() {
	if (intentDocClick) document.removeEventListener("click", intentDocClick);
	if (intentDocKeydown) document.removeEventListener("keydown", intentDocKeydown);
	intentDocClick = null;
	intentDocKeydown = null;
}

/** @param {HTMLElement} intentForm @param {() => void} closeMenus @param {AbortSignal} signal */
function bindIntentListeners(intentForm, closeMenus, signal) {
	signal.addEventListener("abort", cleanupIntentListeners, { once: true });
	// Replacing a same-route view (for example after a background refresh)
	// also emits route-render-start, but keep this defensive cleanup so a
	// mount cannot ever leave an older pair attached.
	cleanupIntentListeners();
	intentDocClick = (e) => {
		if (!intentForm.contains(/** @type {Node} */ (e.target))) closeMenus();
	};
	intentDocKeydown = (e) => {
		if (e.key === "Escape") closeMenus();
	};
	document.addEventListener("click", intentDocClick);
	document.addEventListener("keydown", intentDocKeydown);
}

/** @typedef {[string, string]} IntentOption */
/** @typedef {{label: () => string, anyLabel: () => string, param: string, options: IntentOption[]}} IntentAxis */
/** @type {{audiences: IntentAxis, tasks: IntentAxis}} */
const INTENT_AXES = {
	audiences: {
		label: () => t("home.madeFor", "made for"),
		anyLabel: () => t("home.anyone", "anyone"),
		param: "audiences__term",
		options: PERSONAS.map(([, label, term]) => [term, label.toLowerCase()])
	},
	tasks: {
		label: () => t("home.to", "to"),
		anyLabel: () => t("home.doAnything", "do anything"),
		param: "tasks__term",
		options: NEEDS.map(([, label, term]) => [term, label.toLowerCase()])
	}
};

/** @typedef {{ axis: string, term: string, wiki: string }} IntentState */
/** @import {PersonalTools} from "../lib/core/home-data.js" */
/** @typedef {PersonalTools | {status: "loading"}} PersonalSection */
/** @typedef {{ favorites: PersonalTools, ownTools: PersonalTools }} PersonalHomeModel */
/** @typedef {{ lists: ToolList[], featuredRanked: Tool[], mostListedRanked: Tool[], recentTools: Tool[], personal?: {favorites: PersonalSection, ownTools: PersonalSection}, cacheFallback?: boolean, replica?: unknown }} HomeModel */
/** @typedef {Tool & { endorsement?: { count?: number } }} HomeTool */

/** @returns {IntentOption[]} */
function intentAxisItems() {
	return Object.entries(INTENT_AXES).map(([value, cfg]) => [value, cfg.label()]);
}
/** @param {string} axis */
function intentAxis(axis) {
	return axis === "tasks" ? INTENT_AXES.tasks : INTENT_AXES.audiences;
}
/** @param {string} axis @returns {IntentOption[]} */
function intentTermItems(axis) {
	const cfg = intentAxis(axis);
	return [["", cfg.anyLabel()], ...cfg.options];
}
/** @returns {IntentOption[]} */
function projectItems() {
	return [
		["", t("home.anyProject", "any project")],
		["wikidata.org", t("home.wikiWikidata", "Wikidata")],
		["commons.wikimedia.org", t("home.wikiCommons", "Commons")],
		["en.wikipedia.org", t("home.wikiEnglishWikipedia", "English Wikipedia")],
		["*.wikipedia.org", t("home.wikiAnyWikipedia", "Any Wikipedia")],
		["*.wikisource.org", t("home.wikiAnyWikisource", "Any Wikisource")],
		["meta.wikimedia.org", t("home.wikiMetaWiki", "Meta-Wiki")]
	];
}

/**
 * @param {IntentOption[]} items
 * @param {string} value
 */
function itemLabel(items, value) {
	const hit = items.find(([v]) => v === value);
	// Stryker disable next-line ConditionalExpression,LogicalOperator,StringLiteral: callers only pass values that exist in items, so `hit` is always found and this defensive fallback is unreachable.
	return hit ? hit[1] : (items[0] && items[0][1]) || "";
}
/**
 * @param {string} kind
 * @param {IntentOption[]} items
 * @param {string} [selected]
 */
// Stryker disable next-line StringLiteral: every caller passes `selected`, so the default value is never used — equivalent.
function intentOptionButtons(kind, items, selected = "") {
	return items
		.map(
			([value, label]) =>
				`<button class="intent__option${value === selected ? " is-active" : ""}" type="button" role="menuitemradio" aria-checked="${value === selected}" data-intent-option="${esc(kind)}" data-value="${esc(value)}">${esc(label)}</button>`
		)
		.join("");
}
/**
 * @param {string} kind
 * @param {string} label
 * @param {IntentOption[]} items
 * @param {string} selected
 */
function intentChoice(kind, label, items, selected) {
	return `<span class="intent__choice" data-intent-choice="${esc(kind)}">
		<button class="intent__word" type="button" data-intent-trigger="${esc(kind)}" aria-haspopup="menu" aria-expanded="false"><span data-intent-label="${esc(kind)}">${esc(label)}</span></button>
		<span class="intent__menu" data-intent-menu="${esc(kind)}" role="menu" hidden>${intentOptionButtons(kind, items, selected)}</span>
	</span>`;
}
/**
 * @param {{ role?: string, wiki?: string } | null | undefined} ctx
 * @returns {IntentState}
 */
function intentStateFromContext(ctx) {
	return { axis: "audiences", term: (ctx && ctx.role) || "", wiki: (ctx && ctx.wiki) || "" };
}
/** @param {IntentState} state */
function homeFilterParams(state) {
	const params = new URLSearchParams();
	const cfg = intentAxis(state.axis);
	if (state.term) params.set(cfg.param, state.term);
	if (state.wiki) params.set("wiki__term", state.wiki);
	return params;
}
/** @param {IntentState} state */
function hasHomeFilters(state) {
	return Boolean(state.term || state.wiki);
}
/** @param {IntentState} state */
function searchHrefForState(state) {
	const params = homeFilterParams(state);
	return `/search${params.toString() ? `?${params.toString()}` : ""}`;
}
/**
 * @param {Tool} t
 * @param {IntentState} state
 */
function toolMatchesIntent(t, state) {
	if (state.term) {
		const values = state.axis === "tasks" ? t.tasks : t.audiences;
		if (!values.includes(state.term)) return false;
	}
	if (state.wiki && !wikiMatches(t.forWikis, state.wiki)) return false;
	return true;
}
/**
 * @param {Tool[]} tools
 * @returns {Tool[]}
 */
function dedupeTools(tools) {
	/** @type {Set<string>} */
	const seen = new Set();
	/** @type {Tool[]} */
	const out = [];
	for (const t of tools) {
		if (!t.name || seen.has(t.name)) continue;
		seen.add(t.name);
		out.push(t);
	}
	return out;
}
/**
 * @param {HomeTool[]} tools
 * @returns {HomeTool[]}
 */
function sortedByEndorsements(tools) {
	return [...tools].sort(
		(a, b) =>
			((b.endorsement && b.endorsement.count) || 0) - ((a.endorsement && a.endorsement.count) || 0) ||
			a.title.localeCompare(b.title)
	);
}
/** @param {Tool[]} recentTools */
function recentToolsHTML(recentTools) {
	const maintainerLabel = t("home.maintainer", "Maintainer:");
	return (
		recentTools
			.map(
				(t) => `
		<li><a href="${toolHref(t.name)}">${avatar(t.title)}
			<div><div class="recent__title"${textAttrs(t.title, t.titleLanguage)}>${esc(t.title)}</div>
			<div class="recent__meta">${maintainerLabel} <span${dirAttrs(t.maintainer)}>${esc(t.maintainer)}</span></div></div>
			${updatedTimeTag(t.modified, "recent__when")}</a></li>`
			)
			.join("") ||
		`<li class="recent__empty">${t("home.recentEmpty", "No recently updated tools match this sentence.")}</li>`
	);
}
/**
 * @param {Tool[]} tools
 * @param {string} empty
 * @param {boolean} [ranked]
 */
function toolsGridHTML(tools, empty, ranked = false) {
	return toolGrid(tools, ranked) || `<p class="empty">${esc(empty)}</p>`;
}
/**
 * @param {ToolList[]} lists
 * @param {string} empty
 */
function listsGridHTML(lists, empty) {
	return lists.length > 0 ? grid("grid-lists", lists, listCard) : `<p class="empty">${esc(empty)}</p>`;
}
/**
 * Resolve favorite names from the local-first canonical cache, then fill gaps
 * from the last published local catalog generation. The order follows the user's saved order.
 * @param {string[]} names
 * @param {() => boolean} current
 * @returns {Promise<PersonalTools>}
 */
async function favoriteToolsForHome(names, current) {
	if (names.length === 0) return { status: "ready", tools: [] };
	/** @type {Tool[]} */
	let cached = [];
	let cacheFailed = false;
	try {
		cached = await cachedCanonicalTools({ names, limit: names.length });
	} catch {
		cacheFailed = true;
	}
	if (!current()) return unavailableTools();
	const found = new Set(cached.map((tool) => tool.name));
	const missing = names.filter((name) => !found.has(name));
	/** @type {Tool[]} */
	let live = [];
	if (missing.length > 0) live = /** @type {Tool[]} */ (await getToolsByName(missing));
	const byName = new Map([...cached, ...live].map((tool) => [tool.name, tool]));
	const tools = /** @type {Tool[]} */ (names.map((name) => byName.get(name)).filter(Boolean));
	return cacheFailed && tools.length === 0 ? { status: "failed" } : { status: "ready", tools };
}

/** @returns {PersonalTools} */
function unavailableTools() {
	return { status: "failed" };
}

/**
 * @param {string} title
 * @param {string} href
 * @param {PersonalSection} section
 * @param {string} empty
 * @param {string} error
 * @param {Array<()=>void>} mounts
 */
function personalToolsSectionHTML(title, href, section, empty, error, mounts) {
	let body;
	switch (section.status) {
		case "loading":
			body = cardGridSkeleton("tool", 4);
			break;
		case "failed":
			body = `<p class="empty">${esc(error)}</p>`;
			break;
		case "ready": {
			const cards = pagedGrid(href, section.tools, (rows) => toolsGridHTML(rows, empty));
			body = cards.html;
			if (cards.mount) mounts.push(cards.mount);
			break;
		}
	}
	return `<div class="section-head"><h2>${esc(title)}</h2><a class="link" href="${href}">${t("home.viewAll", "View all")}</a></div>${body}`;
}
/**
 * @param {HomeModel} model
 * @param {IntentState} state
 * @param {Array<()=>void>} [mounts]
 */
function renderHomeMain(model, state, mounts = []) {
	if (model.personal) {
		return `${personalToolsSectionHTML(
			t("home.yourFavorites", "Your favorite tools"),
			"/favorites",
			model.personal.favorites,
			t("home.noFavorites", "You have not saved any favorite tools yet."),
			t("home.favoritesError", "Your favorites could not be loaded right now."),
			mounts
		)}
		${personalToolsSectionHTML(
			t("home.yourTools", "Your tools"),
			"/my-tools",
			model.personal.ownTools,
			t("home.noOwnTools", "No Toolhub tools are currently associated with your account."),
			t("home.ownToolsError", "Your tools could not be loaded right now."),
			mounts
		)}`;
	}
	const filtered = hasHomeFilters(state);
	const featuredHref = filtered ? searchHrefForState(state) : "/featured-tools";
	const fallbackNote = model.cacheFallback
		? `<p class="browse__count-note">${t("home.cachedCanonicalData", "Showing the last published catalog generation.")}</p>
		`
		: "";
	return `${fallbackNote}
		<div class="section-head"><h2>${t("home.featuredTools", "Featured tools")}</h2><a class="link" href="${featuredHref}">${t("home.viewAll", "View all")}</a></div>
		${toolsGridHTML(model.featuredRanked, t("home.noToolsMatch", "No tools match this sentence."))}
		<div class="section-head"><h2>${t("home.mostListed", "Most listed")}</h2><a class="link" href="${filtered ? searchHrefForState(state) : "/lists"}">${filtered ? t("home.viewAll", "View all") : t("home.viewLists", "View lists")}</a></div>
		${toolsGridHTML(model.mostListedRanked, t("home.noListedToolsMatch", "No listed tools match this sentence."), true)}
		<div class="section-head"><h2>${t("home.curatedLists", "Curated lists")}</h2><a class="link" href="/lists">${t("home.viewAllLists", "View all lists")}</a></div>
		${listsGridHTML(model.lists.slice(0, 6), t("home.noCuratedListsMatch", "No curated lists match this sentence."))}`;
}

/**
 * Render every tool from every upstream administrator-featured list.
 * This is intentionally a complete aggregate view; ranking policy remains in
 * the shared context signal so the homepage and this page stay consistent.
 * @returns {Promise<{ title: string, html: string, mount?:()=>void }>}
 */
export async function viewFeaturedTools() {
	const lists = await featuredLists();
	const tools = dedupeTools(lists.flatMap((list) => list.tools));
	await Promise.all([
		attachEndorsements(tools, { defer: true }),
		attachEvolvedSummaries(tools, { graceMs: EVOLVED_SUMMARY_GRACE_MS })
	]);
	const ranked = rankFitsFirst(tools);
	const cards = pagedGrid("featured", ranked, (rows) =>
		toolsGridHTML(rows, t("home.noFeaturedTools", "No featured tools found."))
	);
	return {
		mount: cards.mount,
		title: t("home.featuredToolsDocTitle", "Featured tools — Toolhub"),
		html: `<div class="container page">
		<div class="section-head"><h1 class="page__title">${t("home.featuredTools", "Featured tools")}</h1><a class="link" href="/lists">${t("home.viewFeaturedLists", "View featured lists")}</a></div>
		<p class="page__intro">${t("home.featuredToolsIntro", "Tools included in public lists selected for the Toolhub landing page.")}</p>
		${cards.html}
	</div>`
	};
}

/**
 * Rank all candidates using the initial endorsement cache. Only the two
 * displayed grids use health scores. Recent links show names and dates.
 * @param {Tool[]} featured
 */
async function enrichHomeTools(featured) {
	await attachEndorsements(featured, { defer: true });
	const featuredRanked = rankFitsFirst(featured).slice(0, 8);
	const mostListedRanked = rankFitsFirst(sortedByEndorsements(featured)).slice(0, 8);
	await attachEvolvedSummaries([...featuredRanked, ...mostListedRanked], { graceMs: EVOLVED_SUMMARY_GRACE_MS });
	return { featuredRanked, mostListedRanked };
}

/**
 * Build the home model from the server-composed /v1/home/ payload.
 * Returns null when the endpoint is unavailable or empty, so the caller falls
 * back to fetching each section itself.
 * @returns {Promise<HomeModel | null>}
 */
async function composedHomeModel() {
	const { current } = homeContext();
	const data = await homeSnapshot();
	if (!current() || !data) return null;
	const { lists, recentTools } = data;
	const featured = dedupeTools(lists.flatMap((l) => l.tools));
	if (featured.length === 0 && recentTools.length === 0) return null;
	// Seed first so only missing summaries need a request.
	seedEvolvedSummaries(data.summaries || {}, data.updatedAt);
	seedListMemberships(data.endorsements || {}, data.updatedAt);
	const grids = await enrichHomeTools(featured);
	return {
		lists,
		...grids,
		recentTools,
		cacheFallback: false,
		replica: data.replica
	};
}

/**
 * @param {IntentState} state
 * @returns {Promise<HomeModel>}
 */
async function homeSectionsModel(state) {
	const { filtered, failures, fallbackTools, filteredTools, ...sections } = await homeSections(
		homeFilterParams(state)
	);
	let { lists, recentTools } = sections;
	/** @type {Tool[]} */
	let featured;
	if (filtered) {
		featured = filteredTools;
		if (featured.length === 0 && fallbackTools.length > 0) {
			featured = fallbackTools.filter((tool) => toolMatchesIntent(tool, state));
		}
		const matchingNames = new Set(featured.map((t) => t.name));
		lists = lists.filter((l) => l.tools.some((t) => matchingNames.has(t.name) || toolMatchesIntent(t, state)));
	} else {
		featured = dedupeTools(lists.flatMap((l) => l.tools));
		if (featured.length === 0 && fallbackTools.length > 0) featured = fallbackTools.slice(0, 8);
	}
	if (recentTools.length === 0 && fallbackTools.length > 0) recentTools = fallbackTools.slice(0, 5);
	// Something failed AND nothing loaded → this is an outage, not an empty
	// catalog. Rethrow so viewHome's caller (the router) shows the error page;
	// the interactive refreshHome path catches this and shows its own notice.
	if (failures > 0 && lists.length === 0 && featured.length === 0 && recentTools.length === 0) {
		throw new Error("home: local catalog unavailable");
	}
	const grids = await enrichHomeTools(featured);
	return {
		lists,
		...grids,
		recentTools,
		cacheFallback: failures > 0 && fallbackTools.length > 0
	};
}

/** @param {unknown} replica */
function replicaStatusHTML(replica) {
	if (!isJsonRecord(replica) || typeof replica.lastSuccessAt !== "string" || !replica.lastSuccessAt) return "";
	const stale = replica.stale === true ? ` · ${t("home.replicaStale", "refresh delayed")}` : "";
	return `<p class="hero__replica${replica.stale === true ? " hero__replica--stale" : ""}">${t("home.replicaStatus", "Local catalog · last synchronized")} <time datetime="${esc(replica.lastSuccessAt)}">${esc(replica.lastSuccessAt.replace("T", " ").replace("Z", " UTC"))}</time>${stale}</p>`;
}

function homeViewContext() {
	const initialState = intentStateFromContext(getUserContext());
	return { initialState, authenticated: signedIn() };
}

/**
 * Rebuild the personal sections on each paint. Only the account lookup is
 * cached. A change to the ordered favorites during a read supersedes it.
 * @param {(model: PersonalHomeModel)=>void} update
 * @param {() => boolean} current
 */
async function loadPersonalHome(update, current) {
	if (!current()) return;
	const cached = cachedOwnTools();
	/** @param {Promise<PersonalTools>} own
	 * @param {boolean} refresh
	 * @param {PersonalTools} [selected]
	 * @returns {Promise<void>}
	 */
	async function paint(own, refresh, selected) {
		if (!current()) return;
		const names = favNames();
		const stillSelected = () => {
			if (!current()) return false;
			const latest = favNames();
			return latest.length === names.length && names.every((name, i) => latest[i] === name);
		};
		const [favorites, ownTools] = await Promise.all([
			selected ?? favoriteToolsForHome(names, stillSelected).catch(unavailableTools),
			own.catch(unavailableTools)
		]);
		if (!stillSelected()) return paint(own, refresh);
		const tools = [favorites, ownTools].flatMap((section) => (section.status === "ready" ? section.tools : []));
		await Promise.all([
			attachEndorsements(tools, { defer: true }),
			attachEvolvedSummaries(tools, { graceMs: EVOLVED_SUMMARY_GRACE_MS })
		]);
		if (!stillSelected()) return paint(own, refresh);
		update({ favorites, ownTools });
		if (!refresh || !current()) return;
		// Another mount may have refreshed while favorites were resolving.
		const latest = cachedOwnTools();
		const fresh = latest && !latest.refresh ? latest.section : await ownToolsForHome().catch(unavailableTools);
		if (fresh.status === "failed" && stillSelected()) return;
		return paint(
			fresh.status === "ready" ? Promise.resolve(fresh) : own,
			false,
			stillSelected() ? favorites : undefined
		);
	}
	return paint(cached ? Promise.resolve(cached.section) : ownToolsForHome(), Boolean(cached?.refresh));
}

export async function viewHome() {
	const { initialState, authenticated } = homeViewContext();
	const context = homeContext();
	// Signed-out home is composed in one request; filtered and personal views
	// retain their parallel local queries and deferred enrichment.
	const composed =
		authenticated || hasHomeFilters(initialState)
			? null
			: await composedHomeModel().catch(() => {
					reportFailure("composed-home");
					return null;
				});
	if (!context.current()) throw new DOMException("Catalog changed", "AbortError");
	const [home, initialModel] = composed
		? [{ replica: composed.replica }, composed]
		: await Promise.all([
				homeReplica(),
				authenticated
					? Promise.resolve(
							/** @type {HomeModel} */ ({
								lists: [],
								featuredRanked: [],
								mostListedRanked: [],
								recentTools: []
							})
						)
					: homeSectionsModel(initialState)
			]);
	initialModel.personal = authenticated
		? {
				favorites: { status: "loading" },
				ownTools: { status: "loading" }
			}
		: undefined;
	const replicaNote = replicaStatusHTML(home.replica);
	const searchLabel = esc(t("search.globalLabel", "Search tools, skills, and people"));
	const intentAxis = initialState.axis;
	const intentTerm = initialState.term;
	const intentWiki = initialState.wiki;

	const myToolsBtn = button(t("home.myTools", "My tools"), {
		// Stryker disable next-line StringLiteral: `button()` defaults `variant` to "outline", so mutating this explicit "outline" to "" produces identical markup — equivalent.
		variant: "outline",
		href: "/my-tools"
	});

	const html = `
	<section class="hero">
		<h1 class="hero__title">${t("home.heroTitle", "The community catalog of Wikimedia tools")}</h1>
		<div class="hero__explore">
			<form class="intent" data-intent-form data-axis="${esc(intentAxis)}" data-term="${esc(intentTerm)}" data-wiki="${esc(intentWiki)}">
				<div class="intent__sentence" aria-label="${t("home.buildAToolSearch", "Build a tool search")}">
					<span class="intent__copy">${t("home.iWantToSeeTools", "I want to see tools")}</span>
					${intentChoice("axis", itemLabel(intentAxisItems(), intentAxis), intentAxisItems(), intentAxis)}
					${intentChoice("term", itemLabel(intentTermItems(intentAxis), intentTerm), intentTermItems(intentAxis), intentTerm)}
					<span class="intent__copy">${t("home.on", "on")}</span>
					${intentChoice("wiki", itemLabel(projectItems(), intentWiki), projectItems(), intentWiki)}
					<button class="intent__go" type="submit">${t("home.seeTools", "See tools")}</button>
					<button class="intent__clear" type="button" data-intent-clear${hasHomeFilters(initialState) ? "" : " disabled"}>${t("home.clear", "clear")}</button>
				</div>
			</form>
		</div>
		<div class="hero__or" aria-hidden="true">${t("home.or", "or")}</div>
		<form class="search" role="search" data-home-search>
			<label for="home-q" class="skip-label">${searchLabel}</label>
			<input id="home-q" class="search__input" type="search" aria-label="${searchLabel}" placeholder="${searchLabel}…" autocomplete="off" />
			${button(t("home.search", "Search"), { variant: "primary", type: "submit", cls: "search__btn" })}
		</form>${
			replicaNote
				? `
		${replicaNote}`
				: ""
		}
	</section>
	<div class="container layout">
		<div class="layout__main home-results" data-home-main aria-live="polite">
			${renderHomeMain(initialModel, initialState)}
		</div>
		<aside class="layout__side">
			<div class="panel"><h3 class="panel__title">${t("home.recentlyUpdated", "Recently updated")}</h3><ul class="recent" data-home-recent aria-live="polite">${recentToolsHTML(initialModel.recentTools)}</ul></div>
			<div class="panel panel--cta"><div class="cta__icon" aria-hidden="true">${icon("idea", "icon--lg")}</div><h3>${t("home.ctaTitle", "Built a tool for Wikimedia?")}</h3><p>${tWithElements("home.ctaBody", "Add a $1 to your repository, or register it from My tools so other Wikimedians can find it.", { html: "<code>toolinfo.json</code>" })}</p>${myToolsBtn}</div>
		</aside>
	</div>`;
	return {
		title: t("home.docTitle", "Toolhub — discover Wikimedia tools"),
		html,
		mount() {
			/** @type {HTMLElement} */ ($("[data-home-search]")).addEventListener("submit", (e) => {
				e.preventDefault();
				const q = /** @type {HTMLInputElement} */ ($input("#home-q")).value.trim();
				navigateTo(`/search${q ? `?q=${encodeURIComponent(q)}` : ""}`);
			});
			const signal = routeSignal();
			const intentForm = /** @type {HTMLElement} */ ($("[data-intent-form]"));
			const homeMain = /** @type {HTMLElement} */ ($("[data-home-main]"));
			const homeRecent = /** @type {HTMLElement} */ ($("[data-home-recent]"));
			const state = {
				// Stryker disable next-line StringLiteral,LogicalOperator: intentStateFromContext always yields axis "audiences", so data-axis is never empty and the `|| "audiences"` fallback is dead — equivalent.
				axis: intentForm.dataset.axis || "audiences",
				term: intentForm.dataset.term || "",
				wiki: intentForm.dataset.wiki || ""
			};
			let refreshSeq = 0;
			const closeMenus = () => {
				$$("[data-intent-menu]", intentForm).forEach((menu) => {
					menu.hidden = true;
				});
				$$("[data-intent-trigger]", intentForm).forEach((trigger) =>
					trigger.setAttribute("aria-expanded", "false")
				);
			};
			/** @param {string | null} kind @param {boolean | string | null | undefined} on */
			const setMenu = (kind, on) => {
				closeMenus();
				if (!on) return;
				const menu = $(`[data-intent-menu="${kind}"]`, intentForm);
				const trigger = $(`[data-intent-trigger="${kind}"]`, intentForm);
				// Stryker disable next-line ConditionalExpression,LogicalOperator: setMenu is only ever called with a kind from an existing trigger, so both elements are always found — this defensive guard is unreachable.
				if (!menu || !trigger) return;
				menu.hidden = false;
				trigger.setAttribute("aria-expanded", "true");
			};
			const syncIntent = () => {
				const axisItems = intentAxisItems();
				const termItems = intentTermItems(state.axis);
				const wikiItems = projectItems();
				/** @type {HTMLElement} */ ($('[data-intent-label="axis"]', intentForm)).textContent = itemLabel(
					axisItems,
					state.axis
				);
				/** @type {HTMLElement} */ ($('[data-intent-label="term"]', intentForm)).textContent = itemLabel(
					termItems,
					state.term
				);
				/** @type {HTMLElement} */ ($('[data-intent-label="wiki"]', intentForm)).textContent = itemLabel(
					wikiItems,
					state.wiki
				);
				/** @type {HTMLElement} */ ($('[data-intent-menu="axis"]', intentForm)).innerHTML = intentOptionButtons(
					"axis",
					axisItems,
					state.axis
				);
				/** @type {HTMLElement} */ ($('[data-intent-menu="term"]', intentForm)).innerHTML = intentOptionButtons(
					"term",
					termItems,
					state.term
				);
				/** @type {HTMLElement} */ ($('[data-intent-menu="wiki"]', intentForm)).innerHTML = intentOptionButtons(
					"wiki",
					wikiItems,
					state.wiki
				);
				const clear = $input("[data-intent-clear]", intentForm);
				// Stryker disable next-line ConditionalExpression: the clear control is always present in the rendered form, so this guard is always true — equivalent.
				if (clear) clear.disabled = !hasHomeFilters(state);
			};
			const persistIntent = () => {
				setUserContext({ wiki: state.wiki, role: state.axis === "audiences" ? state.term : "" });
			};
			/** @param {HomeModel} model */
			const renderHomeModel = (model) => {
				/** @type {Array<()=>void>} */
				const mounts = [];
				homeMain.innerHTML = renderHomeMain(model, state, mounts);
				for (const mount of mounts) mount();
				homeRecent.innerHTML = recentToolsHTML(model.recentTools);
			};
			const renderHomeError = () => {
				homeMain.innerHTML = `<p class="empty">${t("home.refreshError", "Unable to refresh tools right now.")}</p>`;
				homeRecent.innerHTML = `<li class="recent__empty">${t("home.recentRefreshError", "Unable to refresh recently updated tools.")}</li>`;
			};
			const current = () =>
				context.current() && !signal.aborted && homeMain.isConnected && homeRecent.isConnected;
			if (authenticated) {
				runTask(
					"personal-home",
					loadPersonalHome((personal) => {
						initialModel.personal = personal;
						renderHomeModel(initialModel);
					}, current)
				);
			}
			const refreshHome = async () => {
				if (!current()) return;
				// Stryker disable next-line UpdateOperator: refreshSeq is only ever compared for equality to detect a superseded refresh; ++ and -- both produce a unique value per call, so the stale-guard behaves identically — equivalent.
				const seq = ++refreshSeq;
				homeMain.setAttribute("aria-busy", "true");
				homeRecent.setAttribute("aria-busy", "true");
				try {
					const model = await homeSectionsModel(state);
					if (!current() || seq !== refreshSeq) return;
					model.personal = initialModel.personal;
					renderHomeModel(model);
				} catch {
					if (!current() || seq !== refreshSeq) return;
					renderHomeError();
				} finally {
					if (current() && seq === refreshSeq) {
						homeMain.removeAttribute("aria-busy");
						homeRecent.removeAttribute("aria-busy");
					}
				}
			};
			intentForm.addEventListener("click", (e) => {
				const target = /** @type {EventTarget} */ (e.target);
				const trigger = target.closest("[data-intent-trigger]");
				if (trigger) {
					e.preventDefault();
					const kind = trigger.getAttribute("data-intent-trigger");
					const menu = $(`[data-intent-menu="${kind}"]`, intentForm);
					setMenu(kind, menu && menu.hidden);
					return;
				}
				const option = target.closest("[data-intent-option]");
				if (!option) return;
				e.preventDefault();
				const kind = option.getAttribute("data-intent-option");
				const value = option.getAttribute("data-value") || "";
				if (kind === "axis") {
					// Stryker disable next-line StringLiteral: axis options only carry data-value "audiences" or "tasks" (never empty), so the `|| "audiences"` fallback is dead — equivalent.
					state.axis = value || "audiences";
					state.term = "";
				} else if (kind === "term") {
					state.term = value;
				} else {
					// the only remaining option kind is "wiki"
					state.wiki = value;
				}
				syncIntent();
				persistIntent();
				runTask("refresh-home", refreshHome());
				closeMenus();
			});
			/** @type {HTMLElement} */ ($("[data-intent-clear]", intentForm)).addEventListener("click", () => {
				state.axis = "audiences";
				state.term = "";
				state.wiki = "";
				syncIntent();
				persistIntent();
				runTask("refresh-home", refreshHome());
				closeMenus();
			});
			bindIntentListeners(intentForm, closeMenus, signal);
			intentForm.addEventListener("submit", (e) => {
				e.preventDefault();
				persistIntent();
				navigateTo(searchHrefForState(state));
			});
		}
	};
}

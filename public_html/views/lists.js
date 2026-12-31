// SPDX-License-Identifier: GPL-3.0-or-later
import { actionHandler, exclusiveAction, runTask } from "../lib/core/failures.js";
import {
	retryListPublication,
	publishList,
	deleteOfficialList,
	discardListFallback
} from "../lib/core/list-publishing.js";
import { publicLists, publicList, editableList, searchListCandidates } from "../lib/core/list-catalog.js";
import { $, $input, dirAttrs, esc, textAttrs } from "../lib/core/dom.js";
import { fmt, t } from "../lib/core/i18n.js";
import { ApiError, backendErrorExplanation, getToolsByName } from "../lib/core/api.js";
import {
	attachEndorsements,
	attachEvolvedSummaries,
	EVOLVED_SUMMARY_GRACE_MS,
	rankFitsFirst
} from "../lib/core/signals.js";
import { signedIn } from "../lib/core/session.js";
import { officialWriteAvailable } from "../lib/core/serversync.js";
import { listHref, navigateTo } from "../lib/core/routing.js";
import {
	demoListDelete,
	demoListGet,
	demoListNew,
	demoLists,
	favNames,
	isDemoListId,
	SYNC_STATUS
} from "../lib/core/store.js";
import { button, iconButton } from "../lib/atoms/button.js";
import { fArea, fInput, fieldValue } from "../lib/atoms/form-fields.js";
import { icon } from "../lib/atoms/icon.js";
import { mountChangeReview, shouldProceedWithFieldChanges } from "../lib/molecules/change-review.js";
import { fieldProvenance, syncBadge, syncState, syncStatusPanel } from "../lib/molecules/sync-status.js";
import { accountEmptyState, accountWorkbenchPage } from "../lib/organisms/account-workbench.js";
import { grid, pagedGrid } from "../lib/organisms/grid.js";
import { listCard, listCardData } from "../lib/organisms/list-card.js";
import { toolGrid } from "../lib/organisms/tool-card.js";
import { viewNotFound } from "./static-routes.js";

/**
 * @param {{ title?: string, description?: string, tools?: string[] }} source
 * @param {{ title: string, description: string, tools: string[] }} work
 * @returns {import("../lib/molecules/change-review.js").ChangeDescriptor[]}
 */
function listChangeDescriptors(source, work) {
	return /** @type {import("../lib/molecules/change-review.js").ChangeDescriptor[]} */ ([
		{
			key: "title",
			label: t("lists.title", "Title"),
			before: source.title,
			after: work.title
		},
		{
			key: "description",
			label: t("lists.description", "Description"),
			before: source.description,
			after: work.description
		},
		{
			key: "tools",
			label: t("lists.tools", "Tools"),
			before: source.tools || [],
			after: work.tools,
			type: "ordered-list"
		}
	]);
}

function toolhubSignInRequiredMessage() {
	return t("lists.signInRequired", "Toolhub sign-in is required before saving lists.");
}

/** @param {HTMLElement} out @param {Awaited<ReturnType<typeof publishList>>} res @param {string} destination */
function finishPublication(out, res, destination) {
	if (!out.isConnected) return;
	if (res?.result === SYNC_STATUS.localFallback) {
		out.className = "at__result at__result--err";
		out.textContent = t(
			"lists.officialWriteFailed",
			"Official Toolhub did not accept the write. Saved locally in Evolved instead: $1",
			backendErrorExplanation(res)
		);
		return;
	}
	const officialId = res?.toolhub?.id;
	navigateTo(officialId ? listHref(String(officialId)) : destination);
}

/** @param {{ id: string, title: string, description: string, tools: string[] }} work */
function setupListRetry(work) {
	const retry = $("[data-le-retry]");
	if (!retry) return;
	retry.addEventListener(
		"click",
		exclusiveAction(
			"list-retry",
			async () => {
				const out = /** @type {HTMLElement} */ ($("[data-official-result]"));
				out.className = "at__result";
				out.textContent = t("lists.publishingToToolhub", "Publishing to official Toolhub…");
				try {
					const res = await retryListPublication(work);
					finishPublication(out, res, "/lists");
				} catch (error) {
					out.className = "at__result at__result--err";
					out.textContent = t(
						"lists.officialWriteFailedNoDraft",
						"Official Toolhub did not accept the write: $1",
						backendErrorExplanation(error)
					);
				}
			},
			`list:${work.id}`
		)
	);
}

/**
 * @param {{ id: string }} work
 * @param {boolean} officialEditing
 */
function setupListDelete(work, officialEditing) {
	const del = $("[data-le-delete]");
	if (!del) return;
	del.addEventListener(
		"click",
		exclusiveAction(
			"list-delete",
			async () => {
				const out = /** @type {HTMLElement} */ ($("[data-official-result]"));
				if (officialEditing && officialWriteAvailable()) {
					out.className = "at__result";
					out.textContent = t("lists.publishingToToolhub", "Publishing to official Toolhub…");
					try {
						await deleteOfficialList(work.id);
						if (!out.isConnected) return;
						navigateTo("/lists");
						return;
					} catch (error) {
						out.className = "at__result at__result--err";
						out.textContent = t(
							"lists.officialWriteFailedNoDraft",
							"Official Toolhub did not accept the write: $1",
							backendErrorExplanation(error)
						);
						return;
					}
				}
				if (officialWriteAvailable()) {
					try {
						await discardListFallback(work.id);
						if (!out.isConnected) return;
					} catch (error) {
						out.className = "at__result at__result--err";
						out.textContent = t(
							"lists.officialWriteFailedNoDraft",
							"Official Toolhub did not accept the write: $1",
							backendErrorExplanation(error)
						);
						return;
					}
					if (!demoListDelete(work.id)) return;
					navigateTo("/my-lists");
					return;
				}
				out.className = "at__result at__result--err";
				out.textContent = toolhubSignInRequiredMessage();
			},
			`list:${work.id}`
		)
	);
}

/**
 * @param {string} html
 * @param {string} label
 * @param {Record<string, unknown> | null} meta
 * @returns {string}
 */
function withFieldProvenance(html, label, meta) {
	return meta ? `<div class="sync-field-wrap">${html}${fieldProvenance(label, meta)}</div>` : html;
}

/* ---- Lists overview + list detail -------------------------------------- */
export async function viewLists() {
	// Stryker disable next-line ObjectLiteral: `{}` is equivalent to `{ results: [] }` because the value is read as `.results || []`.
	const live = await publicLists();
	// Signed-in local Evolved lists appear first, clearly tagged.
	const mine = signedIn() ? demoLists().map((list) => listCardData(list)) : [];
	const all = [...mine, ...live];
	const cards = pagedGrid("lists", all, (rows) => grid("grid-lists", rows, listCard));
	const html = `
	<div class="container page">
		<div class="section-head"><h1 class="page__title">${t("lists.curatedLists", "Curated lists")}</h1>
			${signedIn() ? button(t("lists.createAList", "Create a list"), { variant: "primary", href: "/lists/create", icon: "add" }) : ""}</div>
		<p class="page__intro">${t("lists.listsIntro", "Community-published collections of tools for specific tasks and communities.")}</p>
		${all.length > 0 ? cards.html : `<p class="empty">${t("lists.noListsFound", "No lists found.")}</p>`}
	</div>`;
	return { title: t("lists.curatedListsDocTitle", "Curated lists — Toolhub"), html, mount: cards.mount };
}
/**
 * @param {string} id
 * @returns {Promise<{ title: string, html: string, mount?:()=>void }>}
 */
export async function viewList(id) {
	const isDemo = isDemoListId(id);
	let l,
		demoTag = "",
		editBtn = "";
	/** @type {Tool[]} */
	let tools;
	if (isDemo) {
		const d = demoListGet(id);
		if (!d) return viewNotFound();
		tools = /** @type {Tool[]} */ (await getToolsByName(d.tools ?? []));
		l = {
			title: d.title || t("lists.untitledList", "Untitled list"),
			description: d.description || "",
			toolCount: tools.length
		};
		demoTag = ` ${syncBadge(d)}`;
	} else {
		try {
			l = await publicList(id);
			tools = l.tools;
		} catch (error) {
			// 404 → the list is genuinely absent; anything else is an outage and
			// must reach the router boundary, not masquerade as "not found".
			if (error instanceof ApiError && error.status === 404) return viewNotFound();
			throw error;
		}
	}
	if (signedIn()) {
		// Stryker disable next-line StringLiteral: button() defaults variant to "outline", so "" renders identical markup — equivalent.
		editBtn = button(t("lists.editList", "Edit list"), {
			variant: "outline",
			href: `${listHref(id)}/edit`,
			icon: "edit"
		});
	}
	await Promise.all([
		attachEndorsements(tools, { defer: true }),
		attachEvolvedSummaries(tools, { graceMs: EVOLVED_SUMMARY_GRACE_MS })
	]);
	tools = rankFitsFirst(tools);
	const cards = pagedGrid("list", tools, toolGrid);
	const html = `
	<div class="container page">
		<a class="back" href="/lists">${t("lists.allLists", "← All lists")}</a>
		<div class="section-head"><h1 class="page__title"${dirAttrs(l.title)}>${esc(l.title)}${demoTag} <span class="lcard__count">${esc(t("lists.toolCount", "$1 {{PLURAL:$2|tool|tools}}", fmt(l.toolCount), l.toolCount))}</span></h1>${editBtn}</div>
		<div class="prose page__intro"${dirAttrs(l.description)}>${esc(l.description)}</div>
		${tools.length > 0 ? cards.html : `<p class="empty">${t("lists.noToolsInList", "This list has no tools yet.")}</p>`}
	</div>`;
	return { title: t("lists.docTitle", "$1 — Toolhub", l.title), html, mount: cards.mount };
}
// Evolved-local list drafts/fallbacks for the signed-in user.
export function viewMyLists() {
	const cards = demoLists().map((list) => listCardData(list));
	const lists = pagedGrid("mine", cards, (rows) => grid("grid-lists", rows, listCard));
	const createButton = button(t("lists.createAList", "Create a list"), {
		variant: "primary",
		href: "/lists/create",
		icon: "add"
	});
	const body =
		cards.length > 0
			? lists.html
			: accountEmptyState({
					iconName: "list",
					title: t("lists.noListsYetTitle", "No lists yet"),
					body: t(
						"lists.noListsYetBody",
						"Create a list to group useful tools for a task, team, or wiki workflow."
					),
					action: button(t("lists.createFirstList", "Create your first list"), {
						variant: "primary",
						href: "/lists/create",
						icon: "add"
					})
				});
	const html = accountWorkbenchPage({
		active: "lists",
		title: t("lists.yourLists", "Your lists"),
		intro: t(
			"lists.yourListsIntroClean",
			"Lists you create or edit in Evolved, including drafts and local fallbacks."
		),
		actions: createButton,
		body
	});
	return { title: t("lists.yourListsDocTitle", "Your lists — Toolhub"), html, mount: lists.mount };
}
// EXPERIMENTAL — favorites view. Tools are read by name (local-first via getTool); the
// overlay only stores which names are favorited. Needs: GET /api/user/favorites/ in production.
export async function viewFavorites() {
	const tools = /** @type {Tool[]} */ (await getToolsByName(favNames()));
	await Promise.all([
		attachEndorsements(tools, { defer: true }),
		attachEvolvedSummaries(tools, { graceMs: EVOLVED_SUMMARY_GRACE_MS })
	]);
	const cards = pagedGrid("favorites", tools, toolGrid);
	const body =
		tools.length > 0
			? cards.html
			: accountEmptyState({
					iconName: "starOutline",
					title: t("lists.noFavoritesYetTitle", "No favorites yet"),
					body: t(
						"lists.noFavoritesYetBody",
						"Save tools from any card or tool page and they will appear here."
					),
					action: button(t("lists.browseTools", "Browse tools"), {
						variant: "primary",
						href: "/search",
						icon: "search"
					})
				});
	return {
		title: t("lists.favoritesDocTitle", "Favorites — Toolhub"),
		mount: cards.mount,
		html: accountWorkbenchPage({
			active: "favorites",
			title: t("lists.favorites", "Favorites"),
			intro: t("lists.favoritesIntroClean", "Tools you saved for quick return, comparison, or later curation."),
			body
		})
	};
}
// Create/edit a list. Official lists write to Toolhub; Evolved draft lists keep
// using the overlay store as a local fallback.
/**
 * @param {string | null} [id]
 * @returns {{ title: string, html: string, mount: () => void } | { title: string, html: string } | Promise<{ title: string, html: string, mount: () => void } | { title: string, html: string }>}
 */
export function viewListEdit(id = null) {
	const editing = id !== null;
	const localList = editing ? demoListGet(id) : null;
	const src = localList || (editing ? null : demoListNew());
	if (src) return renderListEdit(src, { editing, officialEditing: false });
	if (editing) {
		return editableList(id)
			.then((official) => {
				return official ? renderListEdit(official, { editing: true, officialEditing: true }) : viewNotFound();
			})
			.catch((error) => {
				if (error instanceof ApiError && error.status === 404) return viewNotFound();
				throw error;
			});
	}
	return viewNotFound();
}

/**
 * @param {Parameters<typeof listCardData>[0]} src
 * @param {{ editing: boolean, officialEditing: boolean }} options
 * @returns {{ title: string, html: string, mount: () => void }}
 */
function renderListEdit(src, { editing, officialEditing }) {
	const work = {
		id: String(src.id),
		title: src.title || "",
		description: src.description || "",
		tools: [...(src.tools || [])]
	};
	const listMeta = editing
		? officialEditing
			? { syncStatus: SYNC_STATUS.official }
			: {
					syncStatus: src.syncStatus || SYNC_STATUS.localDraft,
					lastError: src.lastError,
					validationErrors: src.validationErrors,
					reviewStatus: src.reviewStatus
				}
		: null;
	const listState = listMeta ? syncState(listMeta) : null;
	const listStatusPanel = listMeta
		? syncStatusPanel(listMeta, {
				title: t("lists.writeStatus", "List write status"),
				retryAttrs: listState?.retryAvailable && officialWriteAvailable() ? "data-le-retry" : "",
				discardAttrs: officialEditing ? "" : "data-le-delete",
				discardLabel: t("lists.discardLocalList", "Discard local list"),
				showIfOfficial: true
			})
		: "";
	// Stryker disable next-line StringLiteral: button() defaults variant to "outline", so "" renders identical markup — equivalent.
	const searchToolsBtn = button(t("lists.search", "Search"), { variant: "outline", attrs: "data-le-search" });
	const html = `
	<div class="container page le">
		<a class="back" href="${editing ? listHref(work.id) : "/my-lists"}">${t("lists.back", "← Back")}</a>
		<h1 class="page__title">${editing ? t("lists.editList", "Edit list") : t("lists.createAList", "Create a list")} <span class="exp-badge">${t("lists.experimental", "Experimental")}</span></h1>
		<form data-le-form>
			${listStatusPanel}
			${withFieldProvenance(fInput(t("lists.title", "Title"), "le-title", work.title, { req: true, max: 120, reqMark: false }), t("lists.title", "Title"), listMeta)}
			${withFieldProvenance(fArea(t("lists.description", "Description"), "le-desc", work.description, null, { max: 600 }), t("lists.description", "Description"), listMeta)}
			<h2 class="le__h2">${t("lists.tools", "Tools")} <span class="le__count" data-le-count></span></h2>
			${listMeta ? fieldProvenance(t("lists.tools", "Tools"), listMeta) : ""}
			<ol class="le__tools" data-le-tools></ol>
			<div class="le__add">
				<input class="le__input" id="le-q" type="search" aria-label="${t("lists.searchToolsToAdd", "Search tools to add")}" placeholder="${t("lists.searchToolsToAddPlaceholder", "Search tools to add…")}" autocomplete="off" />
				${searchToolsBtn}
			</div>
			<div class="le__results" data-le-results></div>
			<div class="le__actions">
				${button(editing ? t("lists.saveChanges", "Save changes") : t("lists.createList", "Create list"), { variant: "primary", type: "submit" })}
				${editing && officialEditing ? button(t("lists.deleteList", "Delete list"), { variant: "danger", cls: "le__delete", attrs: "data-le-delete" }) : ""}
			</div>
			<p class="at__result" data-official-result aria-live="polite"></p>
		</form>
	</div>`;
	function mount() {
		const form = /** @type {HTMLFormElement} */ ($("[data-le-form]"));
		const changeReview = editing ? mountChangeReview(form) : null;
		const resetChangeReview = () => changeReview?.reset();
		form.addEventListener("input", resetChangeReview);
		form.addEventListener("change", resetChangeReview);
		const toolsEl = /** @type {HTMLElement} */ ($("[data-le-tools]")),
			countEl = /** @type {HTMLElement} */ ($("[data-le-count]")),
			resultsEl = /** @type {HTMLElement} */ ($("[data-le-results]"));
		/** @param {string} n @param {number} i */
		function toolRow(n, i) {
			return `
				<li data-tn="${esc(n)}"><span class="le__tn"${dirAttrs(n)}>${esc(n)}</span>
					<span class="le__rowact">
						${iconButton("chevronUp", t("lists.moveUp", "Move up"), { size: "sm", attrs: 'data-move="up"', disabled: i === 0 })}
						${iconButton("chevronDown", t("lists.moveDown", "Move down"), { size: "sm", attrs: 'data-move="down"', disabled: i === work.tools.length - 1 })}
						${iconButton("close", t("lists.removeFromList", "Remove from list"), { size: "sm", variant: "danger", attrs: "data-rm" })}
					</span></li>`;
		}
		function updateCount() {
			countEl.textContent = t(
				"lists.toolCount",
				"$1 {{PLURAL:$2|tool|tools}}",
				fmt(work.tools.length),
				work.tools.length
			);
			if (work.tools.length === 0) {
				toolsEl.innerHTML = `<li class="le__empty">${t("lists.noToolsYet", "No tools yet — search below to add some.")}</li>`;
			}
		}
		/** @param {Element} row */
		function updateMoves(row) {
			row.querySelector('[data-move="up"]')?.toggleAttribute("disabled", !row.previousElementSibling);
			row.querySelector('[data-move="down"]')?.toggleAttribute("disabled", !row.nextElementSibling);
		}
		toolsEl.innerHTML = work.tools.map((name, i) => toolRow(name, i)).join("");
		updateCount();
		toolsEl.addEventListener("click", (e) => {
			const target = /** @type {EventTarget} */ (e.target);
			const li = target.closest("[data-tn]");
			if (!li) return;
			// Use row position so duplicate tool names still address the clicked row.
			const i = Array.prototype.indexOf.call(toolsEl.children, li);
			const name = work.tools[i];
			if (name === undefined || name !== li.getAttribute("data-tn")) return;
			const move = target.closest("[data-move]");
			if (target.closest("[data-rm]")) {
				const next = li.nextElementSibling || li.previousElementSibling;
				const focused = li.contains(document.activeElement);
				work.tools.splice(i, 1);
				li.remove();
				if (next) updateMoves(next);
				updateCount();
				if (focused) (next ? $("[data-rm]", next) : $input("#le-q"))?.focus();
			} else if (move) {
				const up = move.getAttribute("data-move") === "up";
				const neighbor = up ? li.previousElementSibling : li.nextElementSibling;
				const j = i + (up ? -1 : 1);
				const neighborName = work.tools[j];
				if (!neighbor || neighborName === undefined) return;
				// Move the other row so the active button stays connected.
				const focused = move === document.activeElement;
				work.tools[i] = neighborName;
				work.tools[j] = name;
				if (up) li.after(neighbor);
				else li.before(neighbor);
				updateMoves(li);
				updateMoves(neighbor);
				if (focused && move.hasAttribute("disabled")) $("[data-move]:not([disabled])", li)?.focus();
			} else {
				return;
			}
			resetChangeReview();
		});
		bindListCandidateSearch(work, resultsEl);
		resultsEl.addEventListener("click", (e) => {
			const b = /** @type {HTMLButtonElement | null} */ (
				/** @type {EventTarget} */ (e.target).closest("[data-add]")
			);
			// Stryker disable next-line ConditionalExpression: only [data-add] buttons live in the results list, so clicks always resolve to one — defensive guard.
			if (!b) return;
			const n = /** @type {string} */ (b.getAttribute("data-add"));
			// Stryker disable next-line ConditionalExpression: results for already-listed tools render `disabled`, so an enabled click never targets a tool already in work.tools — guard's false branch is unreachable.
			if (!work.tools.includes(n)) {
				if (work.tools.length === 0) toolsEl.firstElementChild?.remove();
				const previous = toolsEl.lastElementChild;
				work.tools.push(n);
				toolsEl.insertAdjacentHTML("beforeend", toolRow(n, work.tools.length - 1).trimStart());
				if (previous) updateMoves(previous);
				updateCount();
				if (document.activeElement === b) $input("#le-q")?.focus();
				resetChangeReview();
				b.disabled = true;
				b.classList.add("is-in");
				/** @type {HTMLElement} */ (b.querySelector(".icon")).outerHTML = icon("check");
			}
		});
		form.addEventListener(
			"submit",
			exclusiveAction(
				"list-save",
				async (e) => {
					e.preventDefault();
					const title = fieldValue("le-title");
					if (!title) {
						/** @type {HTMLElement} */ ($("#le-title")).focus();
						return;
					}
					work.title = title;
					work.description = fieldValue("le-desc");
					const out = /** @type {HTMLElement} */ ($("[data-official-result]"));
					const canOfficialWrite = officialWriteAvailable();
					if (
						editing &&
						canOfficialWrite &&
						!shouldProceedWithFieldChanges(changeReview, listChangeDescriptors(src, work), out)
					) {
						return;
					}
					if (canOfficialWrite) {
						out.className = "at__result";
						out.textContent = t("lists.publishingToToolhub", "Publishing to official Toolhub…");
						try {
							const res = await publishList(work, officialEditing);
							finishPublication(out, res, listHref(work.id));
							return;
						} catch (error) {
							const msg = backendErrorExplanation(error);
							out.className = "at__result at__result--err";
							out.textContent = t(
								"lists.officialWriteFailedNoDraft",
								"Official Toolhub did not accept the write: $1",
								msg
							);
							return;
						}
					}
					out.className = "at__result at__result--err";
					out.textContent = toolhubSignInRequiredMessage();
				},
				`list:${work.id}`
			)
		);
		setupListRetry(work);
		setupListDelete(work, officialEditing);
	}
	return {
		title: t(
			"lists.docTitle",
			"$1 — Toolhub",
			editing ? t("lists.editList", "Edit list") : t("lists.createAList", "Create a list")
		),
		html,
		mount
	};
}

/** @param {{tools:string[]}} work @param {HTMLElement} resultsEl */
function bindListCandidateSearch(work, resultsEl) {
	const input = /** @type {HTMLInputElement} */ ($input("#le-q"));
	let searchVersion = 0;
	input.addEventListener("input", () => {
		searchVersion++;
		resultsEl.replaceChildren();
	});
	async function runSearch() {
		const attempt = ++searchVersion;
		const q = input.value.trim();
		if (!q) {
			resultsEl.replaceChildren();
			return;
		}
		const current = () => attempt === searchVersion && resultsEl.isConnected && input.value.trim() === q;
		resultsEl.innerHTML = `<p class="le__searching">${t("lists.searching", "Searching…")}</p>`;
		try {
			const rows = await searchListCandidates(q);
			if (!current()) return;
			const selected = new Set(work.tools);
			resultsEl.innerHTML =
				rows.length > 0
					? rows
							.map((t) => {
								const inList = selected.has(t.name);
								return `<button class="le__result${inList ? " is-in" : ""}" type="button" data-add="${esc(t.name)}" ${inList ? "disabled" : ""}>
						${inList ? icon("check") : icon("add")} <span${textAttrs(t.title, t.titleLanguage)}>${esc(t.title)}</span></button>`;
							})
							.join("")
					: `<p class="le__empty">${t("lists.noMatches", "No matches.")}</p>`;
		} catch {
			if (!current()) return;
			resultsEl.innerHTML = `<p class="le__empty">${t("lists.searchFailed", "Search failed.")}</p>`;
		}
	}
	/** @type {HTMLElement} */ ($("[data-le-search]")).addEventListener(
		"click",
		actionHandler("list-search", runSearch)
	);
	input.addEventListener("keydown", (e) => {
		if (e.key === "Enter") {
			e.preventDefault();
			runTask("list-search", runSearch());
		}
	});
}

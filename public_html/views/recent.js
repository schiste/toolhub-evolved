// SPDX-License-Identifier: GPL-3.0-or-later
import { routeSignal } from "./route-signal.js";
import { reportFailure } from "../lib/core/failures.js";
import { isJsonArray, isJsonRecord } from "../lib/core/json.js";
import { $, $$, $input, dirAttrs, esc } from "../lib/core/dom.js";
import { publicActivityRows } from "../lib/core/activity-privacy.js";
import { formats, t, tWithElements, timeTag } from "../lib/core/i18n.js";
import { lookupRecentOwners, recentChanges } from "../lib/core/recent-data.js";
import { authorHref, navigateTo, listHref, toolHref } from "../lib/core/routing.js";
import { DEMO_KEYS, demoFeed, recentOwnerCacheGet, recentOwnerCacheSet } from "../lib/core/store.js";

/* Split out of organisms.css; the router preloads it alongside this module. */
export const STYLESHEET = "/styles/recent.css";

/* ---- Recent changes: data-driven read-only feed ------------------------ */
const RECENT_FILTERS = [
	{ value: "all", label: t("parity.all", "All") },
	{ value: "tools", label: t("parity.tools", "Tools") },
	{ value: "lists", label: t("parity.lists", "Lists") },
	{ value: "other", label: t("parity.other", "Other") }
];
const RECENT_STATUS_FILTERS = [
	{ value: "all", label: t("parity.anyReviewState", "Any review state") },
	{ value: "unknown", label: t("parity.reviewUnknown", "Review unknown") },
	{ value: "unpatrolled", label: t("parity.needsReview", "Needs review") },
	{ value: "patrolled", label: t("parity.patrolled", "Patrolled") },
	{ value: "evolved", label: t("parity.evolvedLocal", "Evolved local") },
	{ value: "suppressed", label: t("parity.suppressed", "Suppressed") }
];
const RECENT_SORTS = [
	{ value: "updated", label: t("parity.sortUpdated", "Updated") },
	{ value: "title", label: t("parity.sortTitle", "Title") },
	{ value: "type", label: t("parity.sortType", "Type") },
	{ value: "owner", label: t("parity.toolOwner", "Tool owner") },
	{ value: "updated_by", label: t("parity.lastUpdatedBy", "Last updated by") },
	{ value: "action", label: t("parity.action", "Action") },
	{ value: "review", label: t("parity.reviewState", "Review state") }
];
const RECENT_DIRECTIONS = [
	{ value: "desc", label: t("parity.descending", "Descending") },
	{ value: "asc", label: t("parity.ascending", "Ascending") }
];
const RECENT_OWNER_FETCH_BATCH = 30;
// Upstream Toolhub reports list revisions as "toollist"; Evolved's own rows
// use "list". Both mean the same thing to a reader.
const RECENT_LIST_TYPES = new Set(["list", "toollist"]);
/** @param {unknown} value */
function activityNames(value) {
	return isJsonArray(value) ? value.filter((name) => typeof name === "string") : [];
}

/** Numeric upstream list IDs and string tool slugs share this field.
 * @param {unknown} value
 */
function activityId(value) {
	return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

/** @param {unknown} value */
function actorName(value) {
	return isJsonRecord(value) && typeof value.username === "string" ? value.username : "";
}

/** Project both live and locally stored rows after the privacy filter.
 * @param {Record<string,unknown>} row
 */
function recentActivity(row) {
	const contentId = activityId(row.content_id);
	if (
		row.content_id !== null &&
		row.content_id !== undefined &&
		typeof row.content_id !== "string" &&
		typeof row.content_id !== "number"
	) {
		return null;
	}
	if (
		isJsonRecord(row.user) &&
		row.user.username !== undefined &&
		row.user.username !== null &&
		typeof row.user.username !== "string"
	) {
		return null;
	}
	return {
		id: row.id ? activityId(row.id) : "",
		parent_id: row.parent_id ? activityId(row.parent_id) : "",
		content_id: contentId,
		content_title: typeof row.content_title === "string" ? row.content_title : "",
		content_type: typeof row.content_type === "string" ? row.content_type : "",
		timestamp: typeof row.timestamp === "string" ? row.timestamp : "",
		comment: typeof row.comment === "string" ? row.comment : "",
		user: { username: actorName(row.user) },
		owner: typeof row.owner === "string" ? row.owner : actorName(row.owner),
		created_by: { username: actorName(row.created_by) },
		maintainer: typeof row.maintainer === "string" ? row.maintainer : "",
		_recentOwner: typeof row._recentOwner === "string" ? row._recentOwner : "",
		_evolved: row._evolved === true,
		source: typeof row.source === "string" ? row.source : "",
		syncStatus: typeof row.syncStatus === "string" ? row.syncStatus : "",
		patrolled: typeof row.patrolled === "boolean" ? row.patrolled : undefined,
		suppressed: row.suppressed === true,
		toolsAdded: activityNames(row.toolsAdded),
		toolsRemoved: activityNames(row.toolsRemoved)
	};
}

/** @typedef {NonNullable<ReturnType<typeof recentActivity>>} Activity */
/** @param {{ content_type?: string }} r */
function isRecentListRow(r) {
	return RECENT_LIST_TYPES.has(String(r.content_type || ""));
}
/**
 * @param {{ content_type?: string }} r
 * @returns {string}
 */
function recentFilterKey(r) {
	if (r.content_type === "tool") return "tools";
	if (isRecentListRow(r)) return "lists";
	return "other";
}
/** @param {{ _evolved?: boolean, source?: string, syncStatus?: string, patrolled?: boolean, suppressed?: boolean }} r */
function recentReviewState(r) {
	if (r._evolved || r.source || r.syncStatus) return "evolved";
	if (r.suppressed) return "suppressed";
	if (r.patrolled === true) return "patrolled";
	if (r.patrolled === false) return "unpatrolled";
	return "unknown";
}
/** @param {string} type */
function recentTypeLabel(type) {
	if (type === "tool") return t("parity.typeTool", "Tool");
	if (RECENT_LIST_TYPES.has(type)) return t("parity.typeList", "List");
	return t("parity.typeOther", "Other");
}
/** @param {string} reviewState */
function recentReviewLabel(reviewState) {
	if (reviewState === "evolved") return t("parity.evolvedData", "Evolved data");
	if (reviewState === "suppressed") return t("parity.suppressed", "Suppressed");
	if (reviewState === "patrolled") return t("parity.patrolled", "Patrolled");
	if (reviewState === "unpatrolled") return t("parity.needsReview", "Needs review");
	return t("parity.reviewUnknown", "Review unknown");
}
/**
 * @param {{ parent_id?: unknown, _evolved?: boolean, comment?: string }} r
 * @returns {string}
 */
function recentActionLabel(r) {
	if (r._evolved || String(r.comment || "").startsWith("Evolved:")) {
		return t("parity.evolvedChange", "Evolved change");
	}
	return r.parent_id ? t("parity.updated", "Updated") : t("parity.created", "Created");
}
/**
 * The diff a recent row points at: the edit that produced it.
 *
 * Only upstream tool revisions have a patch to show. A creation has no parent
 * to compare against, and a local Evolved edit was never sent upstream, so
 * both stay plain text rather than linking somewhere that cannot answer.
 * @param {Activity} r
 */
function recentDiffHref(r) {
	if (r._evolved || r.content_type !== "tool" || !r.content_id || !r.parent_id || !r.id) return "";
	return `${toolHref(r.content_id)}/history/${encodeURIComponent(String(r.parent_id))}/${encodeURIComponent(String(r.id))}`;
}
/** @param {Activity} r */
function recentActionCell(r) {
	const href = recentDiffHref(r);
	const label = esc(recentActionLabel(r));
	return href ? `<a class="recent-table__diff" href="${href}">${label}</a>` : label;
}
/** @param {{ user?: { username?: string } }} r */
function recentUpdatedBy(r) {
	return (r.user && r.user.username) || t("parity.system", "system");
}
/** @param {string} value */
function recentIsCrawlerActor(value) {
	const key = value.trim().toLocaleLowerCase();
	return key === "toolhub" || key === "system";
}
/** @param {{ content_title?: string, content_id?: string }} r */
function recentTitle(r) {
	return String(r.content_title || r.content_id || "—");
}
/** @param {Activity} r */
function ownerFromRecentRow(r) {
	if (r._recentOwner) return String(r._recentOwner);
	if (r.maintainer) return String(r.maintainer);
	if (r.owner) return String(r.owner);
	if (r.created_by.username) return String(r.created_by.username);
	return "";
}
/** @param {Activity} r */
function recentToolName(r) {
	return r.content_type === "tool" && r.content_id ? String(r.content_id) : "";
}
/** @param {Activity[]} rows */
function applyCachedRecentOwners(rows) {
	return rows.map((r) => ({
		...r,
		_recentOwner:
			ownerFromRecentRow(r) || (recentToolName(r) ? recentOwnerCacheGet(recentToolName(r)) : undefined) || ""
	}));
}
/** @param {Activity[]} rows */
function missingOwnerNames(rows) {
	return [
		...new Set(
			rows
				.filter(
					(r) =>
						recentToolName(r) &&
						!ownerFromRecentRow(r) &&
						recentOwnerCacheGet(recentToolName(r)) === undefined
				)
				.map((r) => recentToolName(r))
		)
	];
}
/**
 * @param {string[]} names
 * @param {AbortSignal} signal
 * @param {HTMLElement} table
 * @param {(name: string, owner: string) => void} onOwner
 */
async function enrichRecentOwnersProgressively(names, signal, table, onOwner) {
	const current = () => !signal.aborted && table.isConnected;
	for (let i = 0; i < names.length; i += RECENT_OWNER_FETCH_BATCH) {
		if (!current()) return;
		const batch = names.slice(i, i + RECENT_OWNER_FETCH_BATCH);
		// eslint-disable-next-line no-await-in-loop -- Pace owner enrichment to the endpoint rate limit and stop when detached.
		const results = await lookupRecentOwners(batch, signal);
		if (!current()) return;
		for (const { name, owner, deferred } of results) {
			// A deferred name hit the server's per-request fetch budget: it is unknown,
			// not known-ownerless. Caching "" here would make missingOwnerNames() skip
			// it for the life of the client cache, so leave it out and ask again later.
			if (!deferred) recentOwnerCacheSet(name, owner);
			onOwner(name, owner);
		}
	}
}
/**
 * @param {Activity[]} rows
 * @param {string} sort
 * @param {string} dir
 * @returns {Activity[]}
 */
function sortRecentRows(rows, sort, dir) {
	const collator = formats.titles;
	const text = (/** @type {Activity} */ r, /** @type {keyof Activity} */ key) => String(r[key] || "").trim();
	const updated = sort === "updated";
	const direction = dir === "asc" ? 1 : -1;
	/** @param {Activity} r */
	const value = (r) => {
		if (updated) return recentTitle(r);
		if (sort === "type") return recentTypeLabel(String(r.content_type));
		if (sort === "owner") return ownerFromRecentRow(r);
		if (sort === "updated_by") return recentUpdatedBy(r);
		if (sort === "action") return recentActionLabel(r);
		if (sort === "review") return recentReviewLabel(recentReviewState(r));
		return text(r, "content_title") || text(r, "content_id");
	};
	return rows
		.map((row) => ({ row, time: new Date(row.timestamp || 0).getTime() || 0, key: value(row) }))
		.sort((a, b) =>
			updated
				? direction * (a.time - b.time) || collator.compare(a.key, b.key)
				: direction * collator.compare(a.key, b.key) || b.time - a.time
		)
		.map(({ row }) => row);
}
/**
 * @param {{ show: string, status: string, sort: string, dir: string, q: string, owner: string, user: string }} state
 * @param {{ show?: string, status?: string, sort?: string, dir?: string, q?: string, owner?: string, user?: string }} next
 */
function recentHref(state, next = {}) {
	const show = Object.hasOwn(next, "show") ? next.show || "all" : state.show;
	const status = Object.hasOwn(next, "status") ? next.status || "all" : state.status;
	const sort = Object.hasOwn(next, "sort") ? next.sort || "updated" : state.sort;
	const dir = Object.hasOwn(next, "dir") ? next.dir || "desc" : state.dir;
	const q = Object.hasOwn(next, "q") ? next.q || "" : state.q;
	const owner = Object.hasOwn(next, "owner") ? next.owner || "" : state.owner;
	const user = Object.hasOwn(next, "user") ? next.user || "" : state.user;
	const params = new URLSearchParams();
	if (show !== "all") params.set("show", show);
	if (status !== "all") params.set("status", status);
	if (sort !== "updated") params.set("sort", sort);
	if (dir !== (sort === "updated" ? "desc" : "asc")) params.set("dir", dir);
	if (q) params.set("q", q);
	if (owner) params.set("owner", owner);
	if (user) params.set("user", user);
	const qs = params.toString();
	return `/recent${qs ? `?${qs}` : ""}`;
}
/** @param {string} value @param {{ value: string }[]} allowed @param {string} fallback */
function clampRecentOption(value, allowed, fallback) {
	return allowed.some((o) => o.value === value) ? value : fallback;
}
/** @param {URLSearchParams} params */
function recentState(params) {
	const requestedShow = params.get("show") || "all";
	const legacyStatus = ["patrolled", "unpatrolled"].includes(requestedShow) ? requestedShow : "";
	const requestedSort = params.get("sort") || "updated";
	const alias =
		requestedSort === "newest"
			? { sort: "updated", dir: "desc" }
			: requestedSort === "oldest"
				? { sort: "updated", dir: "asc" }
				: requestedSort === "actor"
					? { sort: "updated_by", dir: "asc" }
					: { sort: requestedSort, dir: params.get("dir") || "" };
	const sort = clampRecentOption(alias.sort, RECENT_SORTS, "updated");
	const defaultDir = sort === "updated" ? "desc" : "asc";
	return {
		show: clampRecentOption(requestedShow, RECENT_FILTERS, "all"),
		status: clampRecentOption(params.get("status") || legacyStatus || "all", RECENT_STATUS_FILTERS, "all"),
		sort,
		dir: clampRecentOption(alias.dir || defaultDir, RECENT_DIRECTIONS, defaultDir),
		q: (params.get("q") || "").trim(),
		owner: (params.get("owner") || "").trim(),
		user: (params.get("user") || "").trim()
	};
}
/** @param {{ value: string, label: string }[]} options @param {string} active */
function recentSelectOptions(options, active) {
	return options
		.map((o) => `<option value="${esc(o.value)}"${o.value === active ? " selected" : ""}>${esc(o.label)}</option>`)
		.join("");
}
/** @param {string} value @param {string} needle */
function recentIncludes(value, needle) {
	return value.toLocaleLowerCase().includes(needle.toLocaleLowerCase());
}
/** @param {Activity} r @param {{ q: string, owner: string, user: string }} state */
function recentTextFiltersMatch(r, state) {
	const owner = ownerFromRecentRow(r);
	const updatedBy = recentUpdatedBy(r);
	if (state.owner && !recentIncludes(owner, state.owner)) return false;
	if (state.user && !recentIncludes(updatedBy, state.user)) return false;
	if (!state.q) return true;
	return recentIncludes(
		[
			recentTitle(r),
			r.content_id,
			recentTypeLabel(String(r.content_type)),
			owner,
			updatedBy,
			recentActionLabel(r),
			recentReviewLabel(recentReviewState(r)),
			r.comment,
			// The tools a list row named. They are the only place those names are
			// written, so without them a search for a tool finds the tool's own
			// rows but not the list that just added it.
			...r.toolsAdded,
			...r.toolsRemoved
		].join(" "),
		state.q
	);
}
/**
 * @param {{ show: string, status: string, sort: string, dir: string, q: string, owner: string, user: string }} state
 * @param {string} sort
 * @param {string} label
 */
function recentSortHeader(state, sort, label) {
	const active = state.sort === sort;
	const firstDir = sort === "updated" ? "desc" : "asc";
	const nextDir = active ? (state.dir === "asc" ? "desc" : "asc") : firstDir;
	const aria = active ? ` aria-sort="${state.dir === "asc" ? "ascending" : "descending"}"` : "";
	const marker = active
		? `<span class="recent-table__sort recent-table__sort--${esc(state.dir)}" aria-hidden="true"></span>`
		: "";
	return `<th scope="col"${aria}><a href="${recentHref(state, { sort, dir: nextDir })}">${esc(label)}${marker}</a></th>`;
}
/** @param {string | undefined | null} value @param {{ crawlerActors?: boolean }} [opts] */
function recentPersonLink(value, opts = {}) {
	const name = String(value || "").trim();
	if (!name) return `<span class="recent-table__muted">—</span>`;
	const href = opts.crawlerActors && recentIsCrawlerActor(name) ? "/crawler-history" : authorHref(name);
	return `<a class="recent-table__person" href="${esc(href)}"${dirAttrs(name)}>${esc(name)}</a>`;
}
/** @param {string | undefined | null} comment */
function recentComment(comment) {
	return comment
		? `<button class="recent-comment" type="button" aria-expanded="false"><span class="recent-comment__text"${dirAttrs(comment)}>${esc(comment)}</span></button>`
		: `<span class="recent-table__muted">—</span>`;
}
/** @param {string} name */
function recentToolLink(name) {
	return `<a class="recent-comment__tool" href="${toolHref(name)}"${dirAttrs(name)}>${esc(name)}</a>`;
}
/** @param {string[]} names */
function recentToolLinks(names) {
	return names.map((name) => recentToolLink(name)).join(t("parity.commaSeparator", ", "));
}
/**
 * Name the tools a grouped list row added or removed over its day.
 *
 * Additions and removals stay labelled separately rather than merging into one
 * run of names: "Added Foo, removed Bar" and "Added Foo and Bar" are different
 * edits, and a reader who cannot tell them apart is worse off than one who saw
 * only the generic upstream comment. Returns "" when the backend named nothing,
 * which is every tool row and any list row whose day netted out to no change.
 * @param {Activity} r
 */
function recentToolChangeHTML(r) {
	const added = r.toolsAdded;
	const removed = r.toolsRemoved;
	if (added.length > 0 && removed.length > 0) {
		return tWithElements(
			"parity.recentToolsAddedRemoved",
			"Added $1, removed $2",
			{ html: recentToolLinks(added) },
			{ html: recentToolLinks(removed) }
		);
	}
	if (added.length > 0) return tWithElements("parity.recentToolsAdded", "Added $1", { html: recentToolLinks(added) });
	if (removed.length > 0) {
		return tWithElements("parity.recentToolsRemoved", "Removed $1", { html: recentToolLinks(removed) });
	}
	return "";
}
/**
 * The comment cell: named tool changes when the backend resolved any, and the
 * bare upstream comment otherwise. The named form is a span rather than the
 * expandable button, because links may not sit inside a button.
 * @param {Activity} r
 */
function recentCommentCell(r) {
	const changed = recentToolChangeHTML(r);
	return changed ? `<span class="recent-comment__change">${changed}</span>` : recentComment(r.comment);
}
/** @param {Activity[]} rows @param {{ show: string, status: string, sort: string, dir: string, q: string, owner: string, user: string }} state */
function visibleRecentRows(rows, state) {
	const byType = state.show === "all" ? rows : rows.filter((r) => recentFilterKey(r) === state.show);
	const byStatus = state.status === "all" ? byType : byType.filter((r) => recentReviewState(r) === state.status);
	return sortRecentRows(
		byStatus.filter((r) => recentTextFiltersMatch(r, state)),
		state.sort,
		state.dir
	);
}
/** @param {Activity} r */
function recentRowHTML(r) {
	const title = esc(recentTitle(r));
	const who = recentUpdatedBy(r);
	const type = String(r.content_type || t("parity.item", "item"));
	const reviewState = recentReviewState(r);
	const typeKey = recentFilterKey(r);
	const toolName = recentToolName(r);
	const contentId = r.content_id
		? `<span class="recent-table__id"${dirAttrs(r.content_id)}>${esc(r.content_id)}</span>`
		: "";
	const link =
		r.content_type === "tool" && r.content_id
			? toolHref(r.content_id)
			: isRecentListRow(r) && r.content_id
				? listHref(r.content_id)
				: null;
	const item = link
		? `<a class="recent-table__item" href="${link}"><strong dir="auto">${title}</strong>${contentId}</a>`
		: `<span class="recent-table__item"><strong dir="auto">${title}</strong>${contentId}</span>`;
	const ownerCellAttr = toolName ? ` data-recent-owner-tool="${esc(toolName)}"` : "";
	return `<tr>
		<td data-label="${t("parity.updatedAt", "Updated")}">${timeTag(r.timestamp)}</td>
		<td data-label="${t("parity.itemTitle", "Item")}">${item}</td>
		<td data-label="${t("parity.type", "Type")}"><span class="recent-chip recent-chip--${esc(typeKey)}">${esc(recentTypeLabel(type))}</span></td>
		<td data-label="${t("parity.toolOwner", "Tool owner")}"${ownerCellAttr}>${recentPersonLink(ownerFromRecentRow(r), { crawlerActors: true })}</td>
		<td data-label="${t("parity.lastUpdatedBy", "Last updated by")}">${recentPersonLink(who, { crawlerActors: true })}</td>
		<td data-label="${t("parity.action", "Action")}">${recentActionCell(r)}</td>
		<td data-label="${t("parity.reviewState", "Review state")}"><span class="recent-chip recent-chip--${esc(reviewState)}">${esc(recentReviewLabel(reviewState))}</span></td>
		<td data-label="${t("parity.comment", "Comment")}" class="recent-table__comment">${recentCommentCell(r)}</td>
	</tr>`;
}
/** @param {Activity[]} rows @param {{ show: string, status: string, sort: string, dir: string, q: string, owner: string, user: string }} state */
function recentRowsHTML(rows, state) {
	return (
		visibleRecentRows(rows, state)
			.map((r) => recentRowHTML(r))
			.join("") ||
		`<tr><td class="recent-empty" colspan="8">${t("parity.noRecentChanges", "No recent changes.")}</td></tr>`
	);
}
/**
 * A tool may have several revisions, including rows hidden by an owner filter.
 * @param {string[]} names
 * @param {Activity[]} rows
 * @param {HTMLElement | null} table
 */
function indexRecentOwners(names, rows, table) {
	/** @type {Map<string, {rows: Activity[], cells: HTMLElement[]}>} */
	const index = new Map();
	for (const name of names) index.set(name, { rows: [], cells: [] });
	for (const row of rows) index.get(recentToolName(row))?.rows.push(row);
	if (table) {
		for (const cell of $$("[data-recent-owner-tool]", table)) {
			index.get(cell.getAttribute("data-recent-owner-tool") || "")?.cells.push(cell);
		}
	}
	return index;
}
/** @param {{ sort: string, q: string, owner: string }} state */
function ownerSensitiveRecentState(state) {
	return Boolean(state.owner || state.q || state.sort === "owner");
}

/**
 * A cold replica has no published-list allowlist, so every upstream list revision
 * fails closed and the Lists filter comes up empty. Say that it is policy rather
 * than a fault. How many rows were withheld is deliberately not shown: a count
 * would itself disclose that an unpublished list changed.
 * @param {boolean} listActivityAvailable
 */
function recentListNoticeHTML(listActivityAvailable) {
	if (listActivityAvailable) return "";
	return `<div class="account-directory__notice" role="status">${t("parity.recentListActivityHidden", "List activity is hidden while the catalog replica refreshes.")}</div>`;
}

// Recent changes — from the local catalog replica (deep-links tools via content_id slug).
export async function viewRecent() {
	const state = recentState(new URLSearchParams(location.search));
	const { changes, listActivityAvailable } = await recentChanges();
	// Local Evolved edits appear at the top of the live feed.
	const merged = applyCachedRecentOwners(
		publicActivityRows(demoFeed(DEMO_KEYS.revisions, changes))
			.map((row) => recentActivity(row))
			.filter((row) => row !== null)
	);
	const showOptions = recentSelectOptions(RECENT_FILTERS, state.show);
	const statusOptions = recentSelectOptions(RECENT_STATUS_FILTERS, state.status);
	const sortOptions = recentSelectOptions(RECENT_SORTS, state.sort);
	const dirOptions = recentSelectOptions(RECENT_DIRECTIONS, state.dir);
	const headers = [
		recentSortHeader(state, "updated", t("parity.updatedAt", "Updated")),
		recentSortHeader(state, "title", t("parity.itemTitle", "Item")),
		recentSortHeader(state, "type", t("parity.type", "Type")),
		recentSortHeader(state, "owner", t("parity.toolOwner", "Tool owner")),
		recentSortHeader(state, "updated_by", t("parity.lastUpdatedBy", "Last updated by")),
		recentSortHeader(state, "action", t("parity.action", "Action")),
		recentSortHeader(state, "review", t("parity.reviewState", "Review state")),
		`<th scope="col">${t("parity.comment", "Comment")}</th>`
	].join("");
	return {
		title: t("parity.recentChangesDocTitle", "Recent changes — Toolhub"),
		html: `
		<div class="container page recent-page">
			<header class="recent-head">
				<h1 class="page__title">${t("parity.recentChanges", "Recent changes")}</h1>
				<p class="page__intro">${t("parity.recentIntroHybrid", "Background-synchronized Toolhub activity, merged with Evolved-local write activity when a change is saved here.")}</p>
			</header>
			${recentListNoticeHTML(listActivityAvailable)}
			<form class="recent-controls" id="recent-filter-form">
				<div class="recent-controls__filters">
					<label class="recent-control recent-control--wide"><span class="recent-control__label">${t("parity.searchRecent", "Search")}</span><input class="le__input" id="recent-q" type="search" value="${esc(state.q)}" placeholder="${t("parity.searchRecentPlaceholder", "Title, id, comment, owner...")}"></label>
					<label class="recent-control"><span class="recent-control__label">${t("parity.type", "Type")}</span><select id="recent-show">${showOptions}</select></label>
					<label class="recent-control"><span class="recent-control__label">${t("parity.reviewState", "Review state")}</span><select id="recent-status">${statusOptions}</select></label>
					<label class="recent-control"><span class="recent-control__label">${t("parity.toolOwner", "Tool owner")}</span><input class="le__input" id="recent-owner" type="search" value="${esc(state.owner)}"></label>
					<label class="recent-control"><span class="recent-control__label">${t("parity.lastUpdatedBy", "Last updated by")}</span><input class="le__input" id="recent-user" type="search" value="${esc(state.user)}"></label>
				</div>
				<div class="recent-controls__sortbar">
					<label class="recent-control recent-control--sort"><span class="recent-control__label">${t("parity.sortBy", "Sort by")}</span><select id="recent-sort">${sortOptions}</select></label>
					<label class="recent-control recent-control--dir"><span class="recent-control__label">${t("parity.direction", "Direction")}</span><select id="recent-dir">${dirOptions}</select></label>
					<div class="recent-actions">
						<button class="btn btn--primary" type="submit">${t("parity.applyFilters", "Apply")}</button>
						<a class="btn btn--subtle" href="/recent">${t("parity.clearFilters", "Clear")}</a>
					</div>
				</div>
			</form>
			<div class="recent-table-wrap">
				<table class="recent-table">
					<caption class="skip-label">${t("parity.recentChangesTable", "Recent changes table")}</caption>
					<colgroup>
						<col class="recent-table__col recent-table__col--updated">
						<col class="recent-table__col recent-table__col--item">
						<col class="recent-table__col recent-table__col--type">
						<col class="recent-table__col recent-table__col--owner">
						<col class="recent-table__col recent-table__col--updated-by">
						<col class="recent-table__col recent-table__col--action">
						<col class="recent-table__col recent-table__col--review">
						<col class="recent-table__col recent-table__col--comment">
					</colgroup>
					<thead><tr>${headers}</tr></thead>
					<tbody data-recent-body>${recentRowsHTML(merged, state)}</tbody>
				</table>
			</div>
		</div>`,
		mount() {
			/** @param {{ show?: string, status?: string, sort?: string, dir?: string, q?: string, owner?: string, user?: string }} next */
			const navigate = (next = {}) => {
				navigateTo(recentHref(state, next));
			};
			const readForm = () => ({
				show: /** @type {HTMLInputElement} */ ($input("#recent-show")).value,
				status: /** @type {HTMLInputElement} */ ($input("#recent-status")).value,
				sort: /** @type {HTMLInputElement} */ ($input("#recent-sort")).value,
				dir: /** @type {HTMLInputElement} */ ($input("#recent-dir")).value,
				q: /** @type {HTMLInputElement} */ ($input("#recent-q")).value.trim(),
				owner: /** @type {HTMLInputElement} */ ($input("#recent-owner")).value.trim(),
				user: /** @type {HTMLInputElement} */ ($input("#recent-user")).value.trim()
			});
			/** @type {HTMLFormElement | null} */ ($("#recent-filter-form"))?.addEventListener("submit", (event) => {
				event.preventDefault();
				navigate(readForm());
			});
			for (const selector of ["#recent-show", "#recent-status", "#recent-sort", "#recent-dir"]) {
				/** @type {HTMLInputElement} */ ($input(selector)).addEventListener("change", () =>
					navigate(readForm())
				);
			}
			const controls = $(".recent-controls");
			if (controls) controls.setAttribute("data-enhanced", "true");
			const table = $(".recent-table");
			const tbody = $("[data-recent-body]");
			const needsOwnerRerender = ownerSensitiveRecentState(state);
			const rerenderOwnerSensitiveRows = () => {
				if (tbody && tbody.isConnected) tbody.innerHTML = recentRowsHTML(merged, state);
			};
			const ownerNames = missingOwnerNames(merged);
			if (table && ownerNames.length > 0) {
				const signal = routeSignal();
				const targets = indexRecentOwners(ownerNames, merged, needsOwnerRerender ? null : table);
				enrichRecentOwnersProgressively(ownerNames, signal, table, (name, owner) => {
					const group = targets.get(name);
					if (!group) return;
					for (const row of group.rows) row._recentOwner = owner;
					for (const cell of group.cells) cell.innerHTML = recentPersonLink(owner, { crawlerActors: true });
				})
					.then(() => {
						if (!signal.aborted && needsOwnerRerender) rerenderOwnerSensitiveRows();
					})
					.catch(() => {
						if (!signal.aborted) reportFailure("recent-owners");
					});
			}
			table?.addEventListener("click", (event) => {
				const toggle =
					event.target instanceof Element
						? /** @type {HTMLButtonElement | null} */ (event.target.closest(".recent-comment"))
						: null;
				if (!toggle) return;
				toggle.setAttribute(
					"aria-expanded",
					toggle.getAttribute("aria-expanded") === "true" ? "false" : "true"
				);
			});
		},
		styles: [STYLESHEET]
	};
}

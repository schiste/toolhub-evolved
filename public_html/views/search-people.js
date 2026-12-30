// SPDX-License-Identifier: GPL-3.0-or-later
import { reportFailure } from "../lib/core/failures.js";
import { isJsonRecord } from "../lib/core/json.js";
import { dirAttrs, esc } from "../lib/core/dom.js";
import { fmt, t } from "../lib/core/i18n.js";
import { searchCommunity } from "../lib/core/people.js";
import { personHref } from "../lib/core/routing.js";

const PEOPLE_PREVIEW_SIZE = 4;

/** @param {string} query @param {AbortSignal} [signal] */
export async function searchPeoplePreview(query, signal) {
	const q = query.trim().slice(0, 255);
	if (!q) return "";

	const directoryHref = `/people?${new URLSearchParams({ q })}`;
	const directory = await searchCommunity({ q, pageSize: PEOPLE_PREVIEW_SIZE }, signal).catch(() => {
		signal?.throwIfAborted();
		reportFailure("search-people");
		return null;
	});
	const title = t("commandPalette.people", "People");
	const count = directory?.count || 0;
	const summary = count > 0 ? t("authors.communityCount", "$1 results", fmt(count)) : "";
	let body = `<p class="muted" role="status">${esc(t("search.peopleUnavailable", "People search is unavailable."))}</p>`;
	if (directory) {
		const profiles = directory.primaryResults
			.map((item) => {
				if (
					item.kind === "person" &&
					isJsonRecord(item.person) &&
					typeof item.person.id === "string" &&
					item.person.id &&
					typeof item.person.displayName === "string" &&
					item.person.displayName
				) {
					const name = item.person.displayName;
					return `<li><a href="${esc(personHref(item.person.id, typeof item.person.slug === "string" ? item.person.slug : ""))}"${dirAttrs(name)}>${esc(name)}</a></li>`;
				}
				if (
					item.kind === "account" &&
					isJsonRecord(item.account) &&
					(typeof item.account.id === "string" || typeof item.account.id === "number") &&
					item.account.id &&
					typeof item.account.username === "string" &&
					item.account.username
				) {
					const name = item.account.username;
					const href = `/people?${new URLSearchParams({ q, account: String(item.account.id) })}`;
					const kind = t("authors.accountResult", "Official account");
					return `<li><a href="${esc(href)}"${dirAttrs(name)}>${esc(name)}</a> <span class="muted">${esc(kind)}</span></li>`;
				}
				return "";
			})
			.filter(Boolean)
			.slice(0, PEOPLE_PREVIEW_SIZE);
		body =
			profiles.length > 0
				? `<ul class="search-people__list">${profiles.join("")}</ul>`
				: `<p class="empty">${esc(t("search.noPeople", "No people or accounts match this search."))}</p>`;
	}
	return `<section class="search-people" aria-labelledby="search-people-title">
		<div class="section-head">
			<h2 id="search-people-title">${esc(title)}</h2>
			${summary ? `<span class="muted">${esc(summary)}</span>` : ""}
		</div>
		${body}
		<a href="${esc(directoryHref)}">${esc(t("search.openPeopleDirectory", "Search the community directory"))}</a>
	</section>`;
}

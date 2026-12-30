// SPDX-License-Identifier: GPL-3.0-or-later
import { reportFailure } from "../lib/core/failures.js";
import { searchSkills, skillDetail } from "../lib/core/skill-catalog.js";
/** @import {SkillCard} from "../lib/core/skill-catalog.js" */
import { esc, safeHttpUrl } from "../lib/core/dom.js";
import { fmt, t } from "../lib/core/i18n.js";
import { personHref, skillsCatalogHref, toolHref } from "../lib/core/routing.js";

/** @param {SkillCard} skill */
function skillAuthors(skill) {
	return (skill.evolved.authors || [])
		.map((author) => {
			const name = esc(author.name || author.display);
			const credited = author.person_id
				? `<a href="${esc(personHref(author.person_id))}" dir="auto">${name}</a>`
				: `<span dir="auto">${name}</span>`;
			const login = author.github_login;
			const github = login
				? ` <a href="https://github.com/${encodeURIComponent(login)}" dir="ltr">@${esc(login)}</a>`
				: "";
			return credited + github;
		})
		.join(", ");
}

/** @param {SkillCard} skill @param {string} q */
function artifactCard(skill, q) {
	const href = skillsCatalogHref({ id: skill.evolved.artifact_id, q });
	const authors = skillAuthors(skill);
	return `<li class="panel"><h2 class="panel__title"><a href="${esc(href)}" dir="auto">${esc(skill.name)}</a></h2>
		<p class="muted">${t("search.skillFiles", "AI skill · $1 {{PLURAL:$2|file|files}}", fmt(skill.evolved.skill.resources.length), skill.evolved.skill.resources.length)}</p>
		<p dir="auto">${esc(skill.description)}</p>${authors ? `<p>${t("search.skillByline", "By $1", authors)}</p>` : ""}</li>`;
}

/** @param {string} q @param {AbortSignal} [signal] */
export async function searchSkillsPreview(q, signal) {
	const data = await searchSkills(q, "preview", signal).catch(() => {
		signal?.throwIfAborted();
		reportFailure("search-skills");
		return null;
	});
	const title = t("search.skillResults", "AI skills");
	const count = data?.count
		? t("search.viewSkillResults", "View $1 {{PLURAL:$2|skill|skills}}", fmt(data.count), data.count)
		: "";
	const suggested = data?.suggested_author;
	const correction = suggested
		? `<p><a href="/search?${esc(new URLSearchParams({ q: suggested }).toString())}">${esc(t("search.authorSuggestion", "Search all categories for $1", suggested))}</a></p>`
		: "";
	const results =
		data && data.results.length > 0
			? `<ul class="card-grid grid-tools" role="list">${data.results.map((skill) => artifactCard(skill, q)).join("")}</ul>`
			: `<p class="empty">${data ? t("skills.noMatches", "No skills match this search.") : t("skills.catalogUnavailable", "Could not load the skills catalog.")}</p>`;
	return `<section aria-labelledby="search-skill-results"><h2 id="search-skill-results">${title}</h2>${correction}${results}${count ? `<p><a href="${esc(skillsCatalogHref({ q }))}">${esc(count)}</a></p>` : ""}</section>`;
}

/** @param {string} id @param {string} q @param {AbortSignal} [signal] */
async function viewSkill(id, q, signal) {
	const skill = await skillDetail(id, signal);
	const back = `<p><a href="${esc(skillsCatalogHref({ q }))}">${t("search.browseAiSkills", "Browse AI skills")}</a></p>`;
	if (!skill) {
		const title = t("skills.unavailable", "Skill snapshot unavailable");
		return { title, html: `<div class="container page"><h1 class="page__title">${title}</h1>${back}</div>` };
	}
	const snapshot = skill.evolved;
	const sourceUrl = safeHttpUrl(snapshot.source.repository);
	const resources = snapshot.skill.resources.map((resource) => `<li><code>${esc(resource.uri)}</code></li>`).join("");
	const linked = skill.tool_names
		.map((name) => `<li><a href="${esc(toolHref(name))}">${esc(name)}</a></li>`)
		.join("");
	const authors = skillAuthors(skill);
	const { license, compatibility } = snapshot.skill.frontmatter;
	return {
		title: skill.name,
		html: `<div class="container page">
			${back}<h1 class="page__title" dir="auto">${esc(skill.name)}</h1>
			<p dir="auto">${esc(skill.description)}</p>
			<div class="panel"><dl>
				${authors ? `<dt>${t("search.skillAuthors", "Authors")}</dt><dd>${authors}</dd>` : ""}
				<dt>${t("skills.source", "Source repository")}</dt><dd>${sourceUrl ? `<a href="${esc(sourceUrl)}">${esc(sourceUrl)}</a>` : esc(snapshot.source.id)}</dd>
				<dt>${t("tool.skillRoot", "Skill root")}</dt><dd><code>${esc(snapshot.skill.root)}</code></dd>
				<dt>${t("skills.revision", "Source revision")}</dt><dd><code>${esc(snapshot.revision)}</code></dd>
				<dt>${t("skills.digest", "Snapshot SHA-256")}</dt><dd><code>${esc(snapshot.content_sha256)}</code></dd>
				${license ? `<dt>${t("skills.license", "License")}</dt><dd>${esc(String(license))}</dd>` : ""}
				${compatibility ? `<dt>${t("skills.compatibility", "Compatibility")}</dt><dd>${esc(String(compatibility))}</dd>` : ""}
				<dt>${t("tool.skillReviewStatus", "Review status")}</dt><dd>${t("skills.approved", "Approved")}</dd>
				<dt>${t("skills.mcpResource", "MCP resource")}</dt><dd><code>${esc(snapshot.mcp.resource_uri)}</code></dd>
			</dl></div>
			<h2>${t("tool.skillResources", "Resources")}</h2><ul>${resources}</ul>
			${linked ? `<h2>${t("tool.relatedTitle", "Related tools")}</h2><ul>${linked}</ul>` : ""}
		</div>`
	};
}

/** @param {URLSearchParams} params @param {AbortSignal} [signal] */
export async function viewSkillsCatalog(params, signal) {
	const q = (params.get("q") || "").trim();
	const id = params.get("artifact_id");
	if (id) return viewSkill(id, q, signal);
	const page = Math.max(1, Math.min(10000, Number.parseInt(params.get("page") || "1", 10) || 1));
	const data = await searchSkills(q, page, signal);
	if (!data) throw new Error(t("skills.catalogUnavailable", "Could not load the skills catalog."));
	const title = t("search.browseAiSkills", "Browse AI skills");
	const toolsHref = q ? `/search?artifact_type=tool&q=${encodeURIComponent(q)}` : "/search";
	return {
		title,
		html: `<div class="container page">
			<h1 class="page__title">${title}</h1>
			<p><a href="${esc(toolsHref)}">${t("search.browseTools", "Browse tools")}</a></p>
			<form method="get" action="/skills" role="search">
				<label for="catalog-skill-q">${t("skills.search", "Search skills")}</label>
				<input id="catalog-skill-q" type="search" name="q" value="${esc(q)}">
				<button class="btn btn--primary btn--md" type="submit">${t("skills.search", "Search skills")}</button>
			</form>
			<p aria-live="polite">${t("skills.count", "$1 {{PLURAL:$2|skill|skills}}", fmt(data.count), data.count)}</p>
			${data.results.length > 0 ? `<ul class="card-grid grid-tools" role="list">${data.results.map((skill) => artifactCard(skill, q)).join("")}</ul>` : `<p class="empty">${t("skills.noMatches", "No skills match this search.")}</p>`}
			<nav class="pager" aria-label="${t("search.pagination", "Pagination")}">
				${data.previous ? `<a class="pager__btn" href="${esc(skillsCatalogHref({ q, page: page - 1 }))}">${t("pager.prev", "‹ Prev")}</a>` : ""}
				${data.next ? `<a class="pager__btn" href="${esc(skillsCatalogHref({ q, page: page + 1 }))}">${t("pager.next", "Next ›")}</a>` : ""}
			</nav>
		</div>`
	};
}

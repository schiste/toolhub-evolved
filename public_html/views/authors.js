// SPDX-License-Identifier: GPL-3.0-or-later
import { reportFailure } from "../lib/core/failures.js";
import { $, dirAttrs, esc, safeUrl } from "../lib/core/dom.js";
import { authorProfileUrl, toolsByAuthor } from "../lib/core/author-index.js";
import { fmt, t } from "../lib/core/i18n.js";
import { identityQualityLabel, relationshipLabel } from "../lib/core/claims.js";
import { toolBatch } from "../lib/core/tool-normalizer.js";
import { isJsonArray, isJsonRecord } from "../lib/core/json.js";
import { directoryRows, personById, resolvePersonHandle, searchCommunity, toolsForPerson } from "../lib/core/people.js";
import { peopleFromRelationships } from "../lib/core/relationship-people.js";
import { navigateTo, personHref } from "../lib/core/routing.js";
import { attachEvolvedSummaries, EVOLVED_SUMMARY_GRACE_MS } from "../lib/core/signals.js";
import { icon } from "../lib/atoms/icon.js";
import { avatar } from "../lib/atoms/avatar.js";
import { button } from "../lib/atoms/button.js";
import { entityCard } from "../lib/organisms/entity-card.js";
import { grid, pagedGrid } from "../lib/organisms/grid.js";
import { cardSnapshot, toolCard } from "../lib/organisms/tool-card.js";
import { renderPager } from "../lib/molecules/pager.js";
import { communityHeader } from "./community.js";
import { DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS, positiveInteger, resolvePageSize } from "../lib/core/paging.js";

/* Split out of organisms.css; the router preloads it alongside this module. */
export const STYLESHEET = "/styles/authors.css";

const PEOPLE_ROLES = new Set(["author", "maintainer"]);
const PEOPLE_VERIFICATIONS = new Set(["verified", "unverified"]);
const PEOPLE_ACTIVITIES = new Set(["active", "quiet", "unknown"]);
const PEOPLE_ORDERINGS = new Set(["relevance", "relationship", "recent", "name"]);

/** @typedef {Record<string,unknown>} DirectoryRow */
/** @typedef {Awaited<ReturnType<typeof searchCommunity>>} Directory */
/** @typedef {ReturnType<typeof publicProfile>} Profile */

/** @param {unknown} value */
function fields(value) {
	return isJsonRecord(value) ? value : {};
}

/** @param {unknown} value */
function text(value) {
	return typeof value === "string" ? value : "";
}

/** @param {unknown} value */
function labels(value) {
	return isJsonArray(value) ? value.filter((label) => typeof label === "string") : [];
}

/** @param {DirectoryRow|null} data */
function publicProfile(data) {
	const profile = fields(data?.profile);
	const tools = fields(data?.tools);
	return {
		id: text(data?.id),
		slug: text(data?.slug),
		displayName: text(data?.displayName),
		identityQuality: text(data?.identityQuality),
		identifiers: directoryRows(data?.identifiers).map((identifier) => ({
			namespace: text(identifier.namespace),
			value: text(identifier.value)
		})),
		profile: {
			websiteUrl: text(profile.websiteUrl),
			links: labels(profile.links),
			location: text(profile.location),
			bio: text(profile.bio),
			avatarUrl: text(profile.avatarUrl)
		},
		activity: fields(data?.activity),
		contributor: fields(data?.contributor),
		relationshipSummary: fields(data?.relationshipSummary),
		tools: isJsonArray(data?.tools)
			? data.tools
			: {
					count: tools.count,
					page: Number(tools.page) || 1,
					pageSize: Number(tools.pageSize) || 24,
					pageCount: Number(tools.pageCount) || 1
				},
		toolCount: data?.toolCount
	};
}

/** @param {Profile} person */
function profileLinks(person) {
	const links = [];
	const website = safeUrl(person.profile.websiteUrl);
	if (website) links.push(website);
	for (const link of person.profile.links) {
		const url = safeUrl(link);
		if (url && !links.includes(url)) links.push(url);
	}
	const wiki = person.identifiers.find((identifier) => identifier.namespace === "wiki_username")?.value;
	const wikiUrl = wiki ? authorProfileUrl({ wikiUsername: wiki }) : null;
	if (wikiUrl && !links.includes(wikiUrl)) links.push(wikiUrl);
	return links
		.map((url) => {
			let label = t("authors.authorProfile", "Author profile");
			try {
				label = new URL(url).hostname.replace(/^www\./, "");
			} catch {
				reportFailure("author-link");
				// safeUrl has already accepted the URL; retain the localized fallback label.
			}
			return `<a class="author-page__profile" href="${esc(url)}" target="_blank" rel="noopener nofollow">${esc(label)} ${icon("external")}</a>`;
		})
		.join("");
}

/**
 * Render each related tool once. Relationship evidence remains available on the
 * person and tool detail pages instead of being repeated beneath every card.
 * @param {Tool[]} tools
 * @param {{count?: unknown, page?: number, pageSize?: number, pageCount?: number}} toolPage
 */
function relatedTools(tools, toolPage) {
	const count = Number(toolPage.count) || tools.length;
	const page = Number(toolPage.page) || 1;
	const pageSize = Number(toolPage.pageSize) || Math.max(1, tools.length);
	const first = tools.length > 0 ? (page - 1) * pageSize + 1 : 0;
	const last = first + tools.length - 1;
	const cards = pagedGrid(
		"related",
		tools,
		(rows) => {
			const snapshot = cardSnapshot();
			return grid(
				"grid-tools author-page__tool-grid",
				rows,
				(tool) =>
					`<div class="author-tool-card">${toolCard(tool, {}, snapshot)}${"profileSummaryStatus" in tool && tool.profileSummaryStatus === "missing" ? `<p class="author-tool-card__summary-note">${t("authors.toolMetadataUnavailable", "Tool metadata is unavailable; relationships are shown from local evidence.")}</p>` : ""}</div>`
			);
		},
		{ offset: first - 1, total: count }
	);
	const range =
		tools.length > 0
			? t("authors.showingRelatedTools", "Showing $1–$2 of $3", first, last, count)
			: t("authors.noToolsOnPage", "No related tools on this page.");
	return {
		mount: cards.mount,
		html: `<section class="author-page__tools" aria-labelledby="author-related-tools">
		<div class="section-head"><div><h2 id="author-related-tools">${t("authors.relatedTools", "Related tools")}</h2>${cards.mount ? "" : `<p class="muted" aria-live="polite">${esc(range)}</p>`}</div><span class="muted">${count}</span></div>
		${tools.length > 0 ? cards.html : `<p class="empty">${t("authors.noToolsOnPage", "No related tools on this page.")}</p>`}
		<nav class="pager" data-person-tools-pager aria-label="${esc(t("authors.relatedToolsPagination", "Related tools pagination"))}">${renderPager(page, Number(toolPage.pageCount) || 1)}</nav>
	</section>`
	};
}

/** @param {DirectoryRow} activity @param {number} toolCount */
function activityStats(activity, toolCount) {
	const stats = [
		[t("authors.relatedToolsStat", "Related tools"), activity.relatedToolCount ?? toolCount],
		[t("authors.verifiedToolsStat", "Tools with a verified relationship"), activity.verifiedToolCount ?? 0],
		[t("authors.contributionsStat", "Public contributions"), activity.contributionCount ?? 0],
		[t("authors.recentContributionsStat", "Recent contributions"), activity.recentContributionCount ?? 0]
	];
	return `<dl class="author-page__stats">${stats
		.map(([label, value]) => `<div><dt>${esc(label)}</dt><dd>${Number(value) || 0}</dd></div>`)
		.join("")}</dl>`;
}

/** @param {Profile} person @param {Tool[]} tools @param {string} [canonicalHref] */
function renderPerson(person, tools, canonicalHref) {
	const name = person.displayName || t("authors.unknownPerson", "Unknown person");
	const profile = person.profile;
	const externalLinks = profileLinks(person);
	const toolPage = isJsonArray(person.tools)
		? { count: tools.length, page: 1, pageSize: Math.max(1, tools.length), pageCount: 1 }
		: person.tools;
	const toolCount = Number(person.toolCount ?? toolPage.count ?? tools.length) || 0;
	const section = toolCount > 0 ? relatedTools(tools, toolPage) : null;
	const body =
		section?.html ?? `<p class="empty">${t("authors.noToolsFound", "No tools found for this person.")}</p>`;
	const bio = profile.bio ? `<div class="prose author-page__bio">${esc(profile.bio)}</div>` : "";
	const meta = [
		profile.location,
		person.activity.status && person.activity.status !== "unknown" ? person.activity.status : "",
		person.identityQuality ? identityQualityLabel(person.identityQuality) : ""
	]
		.filter(Boolean)
		.join(" · ");
	const avatarUrl = safeUrl(profile.avatarUrl);
	const profileAvatar = avatarUrl
		? `<img class="author-page__avatar" src="${esc(avatarUrl)}" alt="" width="96" height="96" />`
		: avatar(name, "avatar--lg author-page__avatar");
	return {
		title: t("authors.docTitle", "$1 — Toolhub", name),
		html: `<div class="container page author-page">
			<a class="back" href="/search">${t("authors.backToTools", "← Back to tools")}</a>
			<div class="section-head author-page__head">
				<div class="author-page__identity">
					${profileAvatar}
					<div>
					<h1 class="page__title"${dirAttrs(name)}>${esc(name)}</h1>
					<p class="page__intro">${esc(t("authors.toolCount", "$1 {{PLURAL:$2|tool|tools}}", fmt(toolCount), toolCount))}</p>
					${meta ? `<p class="muted">${esc(meta)}</p>` : ""}
					</div>
				</div>
				${externalLinks ? `<div class="author-page__links">${externalLinks}</div>` : ""}
			</div>
			${bio}
			${activityStats(person.activity, toolCount)}
			${body}
		</div>`,
		mount() {
			section?.mount?.();
			if (canonicalHref) globalThis.history.replaceState({}, "", canonicalHref);
			$("[data-person-tools-pager]")?.addEventListener("click", (event) => {
				const button = event.target instanceof Element ? event.target.closest("[data-page]") : null;
				if (!button || !person.id) return;
				const page = positiveInteger(button.getAttribute("data-page"), 1);
				navigateTo(`${personHref(person)}${page > 1 ? `?page=${page}` : ""}`);
			});
		},
		styles: [STYLESHEET]
	};
}

/** @param {DirectoryRow|null} data @param {string} [canonicalHref] */
async function resolvedView(data, canonicalHref) {
	const person = publicProfile(data);
	const tools = toolsForPerson(data);
	for (const tool of tools) {
		tool.relationshipPeople = person.id
			? [
					{
						id: person.id,
						slug: person.slug,
						displayName: person.displayName,
						identifiers: person.identifiers,
						relationships: tool.personRelationships
					}
				]
			: [];
	}
	await attachEvolvedSummaries(tools, { graceMs: EVOLVED_SUMMARY_GRACE_MS });
	return renderPerson(person, tools, canonicalHref);
}

function profileToolPage() {
	return positiveInteger(new URLSearchParams(globalThis.location.search).get("page"), 1);
}

/** @param {Profile["identifiers"][number]} identifier */
function identifierLabel(identifier) {
	const labels = /** @type {Record<string, string>} */ ({
		toolhub_user_id: t("authors.toolhubId", "Toolhub ID"),
		toolhub_username: t("authors.toolhubUsername", "Toolhub"),
		toolforge_username: t("authors.toolforgeUsername", "Toolforge"),
		wikimedia_global_user_id: t("authors.wikimediaId", "Wikimedia ID"),
		wiki_username: t("authors.wikiUsername", "Wiki")
	});
	return `${labels[identifier.namespace] || identifier.namespace || t("authors.identifier", "Identifier")}: ${identifier.value}`;
}

/** @param {DirectoryRow} person */
function disambiguationCard(person) {
	return personCard({ kind: "person", person, identityEvidence: {}, matchBasis: ["identity"] });
}

/** @param {string} name @param {NonNullable<Awaited<ReturnType<typeof resolvePersonHandle>>>} resolution */
function renderDisambiguation(name, resolution) {
	const candidates = resolution.candidates;
	const unresolved = resolution.unresolvedAttributions;
	const choices =
		candidates.length > 0
			? `<section aria-labelledby="author-candidates-title"><h2 id="author-candidates-title" class="people-page__section-title">${t("authors.possiblePeople", "Possible people")}</h2><ul class="card-grid grid-tools" role="list">${candidates.map((person) => `<li>${disambiguationCard(person)}</li>`).join("")}</ul></section>`
			: "";
	const attributions =
		unresolved.length > 0
			? `<section class="people-attributions" aria-labelledby="author-attributions-title"><div class="section-head"><div><h2 id="author-attributions-title">${t("authors.unresolvedAttributions", "Attributions awaiting identity evidence")}</h2><p class="muted people-attributions__intro">${t("authors.disambiguationUnresolved", "These tool attributions use this label but do not contain enough stable evidence to select a person.")}</p></div></div><ul class="people-attributions__list">${unresolved.map((attribution) => unresolvedAttribution(attribution)).join("")}</ul></section>`
			: "";
	return {
		title: t("authors.disambiguationDocTitle", "$1 — Choose a person", name),
		html: `<div class="container page people-page author-disambiguation">
			<a class="back" href="/people">${t("authors.backToPeople", "← Back to people")}</a>
			<header><h1 class="page__title"${dirAttrs(name)}>${esc(name)}</h1><p class="page__intro">${t("authors.disambiguationIntro", "This name does not identify one unique person. Choose a verified identity below.")}</p></header>
			${choices}${attributions}
		</div>`,
		styles: [STYLESHEET]
	};
}

/** Legacy name route; the name is resolved through current identifiers first. @param {string} name @param {AbortSignal} [signal] */
export async function viewAuthor(name, signal) {
	const context = new URLSearchParams(globalThis.location.search).get("context");
	const resolution = await resolvePersonHandle(name, context === "attribution" ? { context } : {}, signal).catch(
		() => {
			signal?.throwIfAborted();
			reportFailure("resolve-person");
			return null;
		}
	);
	signal?.throwIfAborted();
	if (resolution?.status === "resolved" && resolution.person?.id) {
		const page = profileToolPage();
		const canonicalHref = `${personHref(resolution.person)}${page > 1 ? `?page=${page}` : ""}`;
		const person = await personById(resolution.person.id, { toolPage: page }, signal);
		signal?.throwIfAborted();
		return resolvedView(person, canonicalHref);
	}
	if (resolution?.status === "ambiguous") return renderDisambiguation(name, resolution);
	// Toolhub remains canonical and is the final fallback while a newly changed
	// catalog record is waiting for the local people projection to refresh.
	const { tools = [], profile, name: displayName } = await toolsByAuthor(name);
	signal?.throwIfAborted();
	await attachEvolvedSummaries(tools, { graceMs: EVOLVED_SUMMARY_GRACE_MS });
	return renderPerson(
		publicProfile({
			displayName: displayName || name,
			identifiers: [],
			profile: { websiteUrl: authorProfileUrl(profile) },
			activity: { status: "unknown" }
		}),
		tools
	);
}

/** Canonical-slug route with immutable public-id compatibility. @param {string} personReference @param {AbortSignal} [signal] */
export async function viewPerson(personReference, signal) {
	const person = await personById(personReference, { toolPage: profileToolPage() }, signal);
	signal?.throwIfAborted();
	if (!person) return resolvedView(null);
	const path = personHref(person);
	return resolvedView(
		person,
		globalThis.location.pathname === path ? undefined : `${path}${globalThis.location.search}`
	);
}

/** @param {string} role @param {boolean} verified */
function relationshipSummaryLabel(role, verified) {
	const label = relationshipLabel(role);
	return verified
		? t("authors.verifiedRelationship", "Verified $1 relationship", label)
		: t("authors.listedRelationship", "Listed $1", label);
}

/** @param {string} role @param {DirectoryRow} summary */
function relationshipCardSignal(role, summary) {
	const verifiedTypes = labels(summary.verifiedTypes);
	const total = Number(fields(summary.toolCountsByType)[role]) || 0;
	if (role !== "maintainer" || total === 0) {
		return relationshipSummaryLabel(role, verifiedTypes.includes(role));
	}
	const verified = Math.min(total, Number(fields(summary.verifiedToolCountsByType)[role]) || 0);
	const label = relationshipLabel(role);
	if (verified === total) {
		return t(
			"authors.verifiedRelationshipToolCount",
			"Verified $1 relationship · $2 {{PLURAL:$3|tool|tools}}",
			label,
			fmt(total),
			total
		);
	}
	if (verified > 0) {
		return t(
			"authors.partlyVerifiedRelationshipToolCount",
			"$1 · $2 of $3 {{PLURAL:$4|tool|tools}} verified",
			label,
			fmt(verified),
			fmt(total),
			total
		);
	}
	return t(
		"authors.listedRelationshipToolCount",
		"Listed $1 · $2 {{PLURAL:$3|tool|tools}}",
		label,
		fmt(total),
		total
	);
}

/** @param {DirectoryRow} summary */
function relationshipCardMetrics(summary) {
	const counts = fields(summary.toolCountsByType);
	const verifiedCounts = fields(summary.verifiedToolCountsByType);
	/** @type {[string, string][]} */
	const roles = [
		["author", t("authors.authorToolsMetric", "Tools authored")],
		["maintainer", t("authors.maintainerToolsMetric", "Tools maintained")]
	];
	return roles.map(([role, label]) => {
		const total = Number(counts[role]) || 0;
		const verified = Math.min(total, Number(verifiedCounts[role]) || 0);
		return {
			label,
			value: fmt(total),
			detail: total > 0 ? t("authors.verifiedToolCountMetric", "$1 verified", fmt(verified)) : ""
		};
	});
}

/** @param {DirectoryRow} item */
function personCard(item) {
	const person = publicProfile(isJsonRecord(item.person) ? item.person : item);
	if (!person.id && !person.slug) return "";
	const name = person.displayName || t("authors.unknownPerson", "Unknown person");
	const avatarUrl = safeUrl(person.profile.avatarUrl);
	const picture = avatarUrl
		? `<img class="avatar avatar--img entity-card__avatar" src="${esc(avatarUrl)}" alt="" width="48" height="48" loading="lazy" />`
		: avatar(name, "entity-card__avatar");
	const count = Number(person.activity.relatedToolCount) || 0;
	const summary = person.relationshipSummary;
	const verifiedTypes = labels(summary.verifiedTypes);
	const types = labels(summary.types);
	const identityEvidence = fields(item.identityEvidence);
	const account = directoryRows(item.officialAccountMatches)[0];
	const identityLabels = [
		identityEvidence.officialToolhubAccount === true || account
			? t("authors.officialToolhubAccount", "Official Toolhub account")
			: "",
		identityEvidence.wikimediaIdentity === true
			? t("authors.wikimediaIdentity", "Wikimedia identity matched by stable ID")
			: "",
		identityEvidence.toolforgeHandle === true ? t("authors.toolforgeHandle", "Toolforge username") : "",
		identityEvidence.wikiHandle === true ? t("authors.wikiHandle", "Wiki username") : ""
	].filter(Boolean);
	if (identityLabels.length === 0) {
		identityLabels.push(
			...person.identifiers
				.filter((identifier) => identifier.value)
				.map((identifier) => identifierLabel(identifier))
		);
	}
	if (identityLabels.length === 0) identityLabels.push(identityQualityLabel(person.identityQuality));
	const matchBasis = labels(item.matchBasis);
	const matchDetail = matchBasis.includes("tool")
		? t("authors.matchedByTool", "Matched through a related tool")
		: typeof account?.username === "string" && account.username
			? t("authors.accountUsername", "Toolhub username: $1", account.username)
			: "";
	const contributorDetail =
		person.contributor.eligible === true
			? t("authors.observedContribution", "Observed public contribution activity")
			: "";
	return entityCard({
		kind: t("authors.personResult", "Person"),
		kindDetail: identityQualityLabel(person.identityQuality),
		title: name,
		href: personHref(person),
		visual: picture,
		subtitle: t("authors.toolCount", "$1 {{PLURAL:$2|tool|tools}}", fmt(count), count),
		description: [matchDetail, contributorDetail].filter(Boolean).join(" · "),
		metrics: relationshipCardMetrics(summary),
		tags: identityLabels.map((label) => ({ label, className: "entity-card__tag--identity" })),
		signals: types.map((/** @type {string} */ role) => {
			const verified = verifiedTypes.includes(role);
			return {
				label: relationshipCardSignal(role, summary),
				className: verified ? "status status--green" : "signal signal--compact"
			};
		}),
		className: verifiedTypes.length > 0 ? "entity-card--verified" : "entity-card--stable",
		dataName: name.toLocaleLowerCase()
	});
}

/** @param {DirectoryRow[]} evidence */
function supportingEvidenceDisclosure(evidence) {
	if (evidence.length === 0) return "";
	const observations = evidence.reduce(
		(total, item) => total + (Number(item.evidenceCount) || Number(item.attributionCount) || 0),
		0
	);
	const tools = evidence.reduce((total, item) => total + (Number(item.toolCount) || 0), 0);
	return `<details class="community-supporting-evidence">
		<summary class="community-supporting-evidence__summary">${esc(
			t(
				"authors.additionalUnlinkedEvidence",
				"$1 additional {{PLURAL:$2|observation|observations}} across $3 {{PLURAL:$4|tool|tools}} are not safely linked",
				fmt(observations),
				observations,
				fmt(tools),
				tools
			)
		)}</summary>
		<p>${t("authors.unlinkedEvidenceExplanation", "This evidence shares the displayed name but lacks enough stable identity data to attach it to this person.")}</p>
		<ul class="people-attributions__list">${evidence.map((item) => unresolvedAttribution(item)).join("")}</ul>
	</details>`;
}

/** @param {DirectoryRow} item */
function personResult(item) {
	const evidence = directoryRows(item.supportingEvidence);
	return `<div class="community-person-result">${personCard(item)}${supportingEvidenceDisclosure(evidence)}</div>`;
}

/** @param {DirectoryRow} item */
function toolMatchReason(item) {
	const match = fields(item.match);
	const value = String(match.value || fields(item.tool).title || fields(item.tool).name || "");
	const labels = /** @type {Record<string, string>} */ ({
		exact_name: t("authors.toolMatchExact", "Exact tool name or title match"),
		name_prefix: t("authors.toolMatchPrefix", "Tool name or title starts with the search"),
		name_contains: t("authors.toolMatchName", "Tool name or title contains the search"),
		structured_author: t("authors.toolMatchAuthor", "Listed author metadata matches the search"),
		keyword: t("authors.toolMatchKeyword", "Tool keyword matches the search"),
		description_mention: t("authors.toolMatchDescription", "The name is mentioned only in the tool description"),
		person_relationship: t("authors.toolMatchRelationship", "Related through this person's tool relationships")
	});
	return { label: labels[text(match.reason)] || t("authors.toolMatch", "Tool match"), value };
}

/** @param {DirectoryRow} item @param {ReturnType<typeof cardSnapshot>} snapshot @param {(row: unknown) => Tool} normalize */
function directoryToolResult(item, snapshot, normalize) {
	const reason = toolMatchReason(item);
	if (!isJsonRecord(item.tool)) return "";
	const tool = normalize(item.tool);
	tool.relationshipPeople = peopleFromRelationships(item.relationships || []);
	return `<div class="community-tool-result">
		<p class="community-tool-result__reason"><strong>${esc(reason.label)}</strong>${reason.value ? ` <span${dirAttrs(reason.value)}>${esc(reason.value)}</span>` : ""}</p>
		${toolCard(tool, {}, snapshot)}
	</div>`;
}

/** @param {DirectoryRow} item @param {ReturnType<typeof peopleDirectoryState>} state */
function accountResultCard(item, state) {
	const account = fields(item.account);
	if (typeof account.id !== "number" && typeof account.id !== "string") return "";
	const relationshipSummary = isJsonRecord(item.relationshipSummary) ? item.relationshipSummary : null;
	const name = String(account.username || t("accounts.unknown", "Unknown account"));
	const href = peopleDirectoryHref({ ...state, accountId: String(account.id || "") });
	const linked = Boolean(account.personId);
	return entityCard({
		kind: t("authors.accountResult", "Official account"),
		kindDetail: linked
			? t("accounts.linkedPersonShort", "Linked identity")
			: t("authors.accountOnly", "Account only"),
		title: name,
		href,
		visual: avatar(name, "entity-card__avatar"),
		subtitle: account.id ? t("authors.toolhubAccountId", "Toolhub ID $1", String(account.id)) : "",
		description: linked
			? t("accounts.linkedPerson", "Linked to a public person through a stable identifier")
			: t("authors.noPublicRelationship", "No stable public person or tool relationship is linked yet."),
		metrics: linked && relationshipSummary ? relationshipCardMetrics(relationshipSummary) : [],
		tags: [
			{
				label: t("authors.officialToolhubAccount", "Official Toolhub account"),
				className: "entity-card__tag--identity"
			},
			...(account.wikimediaGlobalUserId
				? [
						{
							label: t("authors.wikimediaStableId", "Wikimedia stable ID"),
							className: "entity-card__tag--identity"
						}
					]
				: [])
		],
		className: linked ? "entity-card--stable" : "entity-card--account",
		dataName: name.toLocaleLowerCase()
	});
}

/** @param {DirectoryRow} attribution */
function attributionSignals(attribution) {
	const breakdown = directoryRows(attribution.relationshipBreakdown);
	return breakdown.map((relationship) => {
		const role = relationshipLabel(text(relationship.type));
		const count = Number(relationship.toolCount) || 0;
		if (relationship.status === "verified") {
			return t(
				"authors.verifiedRelationshipToolCount",
				"Verified $1 relationship · $2 {{PLURAL:$3|tool|tools}}",
				role,
				fmt(count),
				count
			);
		}
		if (relationship.status === "stale") {
			return t(
				"authors.staleRelationshipToolCount",
				"Previous $1 verification—renewal needed · $2 {{PLURAL:$3|tool|tools}}",
				role,
				fmt(count),
				count
			);
		}
		return t(
			"authors.listedRelationshipToolCount",
			"Listed $1 · $2 {{PLURAL:$3|tool|tools}}",
			role,
			fmt(count),
			count
		);
	});
}

/** @param {DirectoryRow} attribution */
function unresolvedAttribution(attribution) {
	const label = text(attribution.label) || t("authors.unknownAttribution", "Unknown attribution");
	const tools = Number(attribution.toolCount) || 0;
	const observations = Number(attribution.evidenceCount) || Number(attribution.attributionCount) || 0;
	const signals = attributionSignals(attribution);
	const content = `
		<span class="people-attribution__mark" aria-hidden="true">?</span>
		<span class="people-attribution__content"><strong${dirAttrs(label)}>${esc(label)}</strong><small>${esc(t("authors.toolCount", "$1 {{PLURAL:$2|tool|tools}}", fmt(tools), tools))} · ${esc(t("authors.observationCount", "$1 {{PLURAL:$2|observation|observations}}", fmt(observations), observations))}</small>${signals.length > 0 ? `<span class="people-attribution__signals">${signals.map((/** @type {string} */ signal) => `<span class="signal signal--compact">${esc(signal)}</span>`).join("")}</span>` : ""}</span>
		<span class="people-attribution__status">${t("authors.nameObservedNotPerson", "Name observed in metadata — not a resolved person")}</span>`;
	return `<li class="people-attribution">${content}</li>`;
}

/** @param {string | null} value @param {Set<string>} allowed @param {string} fallback */
function choice(value, allowed, fallback = "") {
	return value && allowed.has(value) ? value : fallback;
}

/** @param {URLSearchParams} [params] */
export function peopleDirectoryState(params = new URLSearchParams(globalThis.location.search)) {
	const legacyView = String(params.get("view") || "");
	return {
		q: String(params.get("q") || "")
			.trim()
			.slice(0, 255),
		page: positiveInteger(params.get("page"), 1),
		pageSize: resolvePageSize(params.get("page_size")),
		role: choice(params.get("role"), PEOPLE_ROLES),
		verification: choice(params.get("verification"), PEOPLE_VERIFICATIONS),
		activity: choice(params.get("activity"), PEOPLE_ACTIVITIES),
		project: String(params.get("project") || "")
			.trim()
			.slice(0, 255),
		ordering: choice(params.get("ordering"), PEOPLE_ORDERINGS, "relevance"),
		contributor: params.get("contributor") === "observed" || legacyView === "contributors",
		accountId: String(params.get("account") || "")
			.trim()
			.slice(0, 64)
	};
}

/** @param {ReturnType<typeof peopleDirectoryState>} state */
function peopleDirectoryHref(state) {
	const params = new URLSearchParams();
	if (state.q) params.set("q", state.q);
	if (state.role) params.set("role", state.role);
	if (state.verification) params.set("verification", state.verification);
	if (state.activity) params.set("activity", state.activity);
	if (state.project) params.set("project", state.project);
	if (state.ordering !== "relevance") params.set("ordering", state.ordering);
	if (state.contributor) params.set("contributor", "observed");
	if (state.pageSize !== DEFAULT_PAGE_SIZE) params.set("page_size", String(state.pageSize));
	if (state.page > 1) params.set("page", String(state.page));
	if (state.accountId) params.set("account", state.accountId);
	return `/people${params.size > 0 ? `?${params}` : ""}`;
}

/** @param {string} value @param {string} current @param {string} label */
function option(value, current, label) {
	return `<option value="${esc(value)}"${value === current ? " selected" : ""}>${esc(label)}</option>`;
}

/** @param {Directory} directory @param {ReturnType<typeof peopleDirectoryState>} state */
function communityResultSummary(directory, state) {
	const results = directory.results;
	const count = Number(directory.count) || 0;
	const totalCount = Number(directory.totalCount) || count;
	const first = results.length > 0 ? (directory.page - 1) * directory.pageSize + 1 : 0;
	const last = first + results.length - 1;
	const source = directory.counts;
	const counts = {
		people: Number(source.people),
		accounts: Number(source.accounts),
		tools: Number(source.tools),
		otherToolMatches: Number(source.otherToolMatches),
		unresolvedAttributions: Number(source.unresolvedAttributions)
	};
	const breakdown = [
		counts.people > 0
			? t("authors.personCount", "$1 {{PLURAL:$2|person|people}}", fmt(counts.people), counts.people)
			: "",
		counts.accounts > 0
			? t(
					"authors.accountCount",
					"$1 {{PLURAL:$2|account-only result|account-only results}}",
					fmt(counts.accounts),
					counts.accounts
				)
			: "",
		counts.tools > 0
			? t("authors.relatedToolCount", "$1 related {{PLURAL:$2|tool|tools}}", fmt(counts.tools), counts.tools)
			: "",
		counts.otherToolMatches > 0
			? t(
					"authors.otherToolMatchCount",
					"$1 other text {{PLURAL:$2|match|matches}}",
					fmt(counts.otherToolMatches),
					counts.otherToolMatches
				)
			: "",
		counts.unresolvedAttributions > 0
			? t(
					"authors.unresolvedCount",
					"$1 {{PLURAL:$2|unresolved attribution|unresolved attributions}}",
					fmt(counts.unresolvedAttributions),
					counts.unresolvedAttributions
				)
			: ""
	].filter(Boolean);
	const range =
		results.length > 0
			? t("authors.showingPrimaryRange", "Showing $1–$2 of $3 primary matches", first, last, count)
			: t("authors.communityCount", "$1 results", totalCount);
	return `${esc(range)}${state.q ? ` ${t("authors.forQuery", "for")} “<span${dirAttrs(state.q)}>${esc(state.q)}</span>”` : ""}${breakdown.length > 0 ? ` <span class="browse__count-note">${esc(breakdown.join(" · "))}</span>` : ""}`;
}

/** @param {Directory["relatedTools"]} section @param {string} title @param {string} intro @param {string} id */
function directoryToolSection(section, title, intro, id) {
	const results = section.results;
	if (results.length === 0) return "";
	const batch = toolBatch();
	const snapshot = cardSnapshot();
	return `<section class="community-result-section" aria-labelledby="${esc(id)}">
		<div class="section-head"><div><h2 id="${esc(id)}">${esc(title)}</h2><p class="muted">${esc(intro)}</p></div><span class="muted">${fmt(section.count)}</span></div>
		<ul class="card-grid grid-tools community-tool-results" role="list">${results.map((item) => `<li>${directoryToolResult(item, snapshot, batch.normalizeTool)}</li>`).join("")}</ul>
		${section.truncated ? `<p class="muted">${t("authors.sectionLimited", "Showing the strongest $1 results. Open a person or refine the search for the complete set.", results.length)}</p>` : ""}
	</section>`;
}

/** @param {Directory["relatedTools"]} section */
function standaloneEvidenceSection(section) {
	const results = section.results;
	if (results.length === 0) return "";
	return `<section class="people-attributions community-result-section" aria-labelledby="community-unresolved-title">
		<div class="section-head"><div><h2 id="community-unresolved-title">${t("authors.namesObserved", "Names observed in metadata")}</h2><p class="muted">${t("authors.namesObservedIntro", "These labels do not identify a unique public person. They remain evidence, not profiles.")}</p></div><span class="muted">${fmt(section.count)}</span></div>
		<ul class="people-attributions__list">${results.map((attribution) => unresolvedAttribution(attribution)).join("")}</ul>
	</section>`;
}

/** @param {Directory} directory @param {ReturnType<typeof peopleDirectoryState>} state */
function communityDirectoryResults(directory, state) {
	const results = directory.results;
	const cards = results
		.map((item) => {
			if (item.kind === "person") return personResult(item);
			if (item.kind === "account") return accountResultCard(item, state);
			return "";
		})
		.filter(Boolean)
		.map((/** @type {string} */ card) => `<li>${card}</li>`)
		.join("");
	const truncated = directory.truncated
		? `<p class="account-directory__notice account-directory__notice--warning" role="status">${t("authors.refineResults", "Many records matched. Refine the search to see the most relevant identities and evidence.")}</p>`
		: "";
	const relatedTools = directoryToolSection(
		directory.relatedTools,
		t("authors.relatedToolsAndMatches", "Related tools and strong matches"),
		t(
			"authors.relatedToolsAndMatchesIntro",
			"Relationships are shown first. Other tools appear only when a structured catalog field matches."
		),
		"community-related-tools-title"
	);
	const otherResults = directory.otherMatches.results;
	const otherMatches =
		otherResults.length > 0
			? `<details class="community-other-matches"><summary class="community-other-matches__summary">${esc(t("authors.otherTextMatches", "$1 other text {{PLURAL:$2|match|matches}}", fmt(directory.otherMatches.count), directory.otherMatches.count))}</summary>${directoryToolSection(directory.otherMatches, t("authors.otherTextMatchesTitle", "Tools mentioning this text"), t("authors.otherTextMatchesIntro", "These tools matched only in descriptive text and may not be maintained or authored by the person you searched for."), "community-other-tools-title")}</details>`
			: "";
	const evidence = standaloneEvidenceSection(directory.unresolvedEvidence);
	const hasAny = results.length > 0 || relatedTools || otherMatches || evidence;
	return `<section aria-labelledby="community-results-title">
		<h2 id="community-results-title" class="skip-label">${t("authors.directoryResults", "Directory results")}</h2>
		${truncated}
		${results.length > 0 ? `<section class="community-result-section" aria-labelledby="community-primary-title"><h2 id="community-primary-title">${t("authors.primaryMatches", "Primary matches")}</h2><ul class="card-grid grid-tools community-results" role="list">${cards}</ul></section>` : ""}
		${relatedTools}${evidence}${otherMatches}
		${hasAny ? "" : `<p class="empty">${t("authors.noCommunityMatches", "No people, official accounts, tools, or unresolved attributions match this search.")}</p>`}
		<nav class="pager" data-people-pager aria-label="${esc(t("authors.peoplePagination", "Directory pagination"))}">${renderPager(directory.page, directory.pageCount)}</nav>
	</section>`;
}

function peopleSearchError() {
	return `<div class="empty people-directory__error" role="alert"><p>${t("authors.peopleSearchFailed", "Community search could not be loaded. Try again.")}</p><button class="btn btn--primary" type="button" data-people-retry>${t("authors.retrySearch", "Retry search")}</button></div>`;
}

/** @param {Directory["accountSync"]} sync */
function accountEvidenceNotice(sync) {
	const status = String(sync.status || "unavailable");
	if (status === "ready") return "";
	if (status === "stale") {
		return `<p class="account-directory__notice account-directory__notice--warning" role="status">${t("authors.staleAccountEvidence", "Official Toolhub account evidence is temporarily stale; the last complete snapshot is being used.")}</p>`;
	}
	if (status === "refreshing" || status === "building") {
		return `<p class="account-directory__notice" role="status">${t("authors.refreshingAccountEvidence", "Official Toolhub account evidence is currently refreshing.")}</p>`;
	}
	return `<p class="account-directory__notice account-directory__notice--warning" role="status">${t("authors.unavailableAccountEvidence", "Official Toolhub account corroboration is currently unavailable. Public identity and relationship results are still shown.")}</p>`;
}

/** @param {string} selected @param {[string, string][]} choices */
function options(selected, choices) {
	return choices.map(([value, label]) => option(value, selected, label)).join("");
}

/** @param {ReturnType<typeof peopleDirectoryState>} state */
function directorySidebar(state) {
	const roleOptions = [
		option("", state.role, t("authors.anyRole", "Any role")),
		...Array.from(PEOPLE_ROLES, (role) => option(role, state.role, relationshipLabel(role)))
	].join("");
	const verificationOptions = options(state.verification, [
		["", t("authors.anyVerification", "Any verification")],
		["verified", t("authors.filterVerified", "Currently verified")],
		["unverified", t("authors.filterUnverified", "Unverified")]
	]);
	const activityOptions = options(state.activity, [
		["", t("authors.anyActivity", "Any activity")],
		["active", t("authors.activityActive", "Active")],
		["quiet", t("authors.activityQuiet", "Quiet")],
		["unknown", t("authors.activityUnknown", "Unknown")]
	]);
	const contributorOptions = options(state.contributor ? "observed" : "", [
		["", t("authors.anyContribution", "Any contribution evidence")],
		["observed", t("authors.observedContributors", "Observed contributors only")]
	]);
	const clearFilters = button(t("authors.clearFilters", "Clear filters"), {
		variant: "outline",
		href: "/people",
		cls: "facets__reset"
	});
	return `<aside class="facets community-facets" aria-label="${esc(t("authors.directoryFilters", "Directory filters"))}">
		<form data-people-search role="search">
			<label for="people-q" class="skip-label">${t("authors.searchCommunity", "Search a person, username, or tool")}</label>
			<input id="people-q" class="facets__search" name="q" type="search" value="${esc(state.q)}" placeholder="${esc(t("authors.searchCommunity", "Search a person, username, or tool"))}" autocomplete="off" />
			<div class="facet-group"><label class="facet-group__title" for="people-role">${t("authors.roleFilter", "Role")}</label><select id="people-role" class="le__input community-facets__control" name="role" data-people-auto>${roleOptions}</select></div>
			<div class="facet-group"><label class="facet-group__title" for="people-verification">${t("authors.verificationFilter", "Verification")}</label><select id="people-verification" class="le__input community-facets__control" name="verification" data-people-auto>${verificationOptions}</select></div>
			<div class="facet-group"><label class="facet-group__title" for="people-activity">${t("authors.activityFilter", "Activity")}</label><select id="people-activity" class="le__input community-facets__control" name="activity" data-people-auto>${activityOptions}</select></div>
			<div class="facet-group"><label class="facet-group__title" for="people-contributor">${t("authors.contributionFilter", "Contribution evidence")}</label><select id="people-contributor" class="le__input community-facets__control" name="contributor" data-people-auto>${contributorOptions}</select></div>
			<div class="facet-group"><label class="facet-group__title" for="people-project">${t("authors.projectFilter", "Project or wiki")}</label><input id="people-project" class="le__input community-facets__control" name="project" value="${esc(state.project)}" placeholder="wikidata.org" /></div>
			${clearFilters}
		</form>
	</aside>`;
}

/** @param {ReturnType<typeof peopleDirectoryState>} state */
function directoryResultControls(state) {
	const orderingOptions = options(state.ordering, [
		["relevance", t("authors.orderRelevance", "Most relevant")],
		["relationship", t("authors.orderRelationship", "Strongest relationships")],
		["recent", t("authors.orderRecent", "Recent activity")],
		["name", t("authors.orderName", "Name (A–Z)")]
	]);
	const pageSizeOptions = PAGE_SIZE_OPTIONS.map((size) =>
		option(String(size), String(state.pageSize), t("authors.peoplePerPage", "$1 per page", size))
	).join("");
	return `<span class="browse__controls">
		<label class="sort"><span class="skip-label">${t("authors.resultsPerPage", "Results per page")}</span><select id="people-page-size">${pageSizeOptions}</select></label>
		<label class="sort"><span class="skip-label">${t("authors.ordering", "Sort by")}</span><select id="people-sort">${orderingOptions}</select></label>
	</span>`;
}

/** @param {AbortSignal} [signal] */
export async function viewPeople(signal) {
	const state = peopleDirectoryState();
	let directory;
	try {
		directory = await searchCommunity(
			{
				...state,
				contributor: state.contributor ? "observed" : ""
			},
			signal
		);
	} catch {
		signal?.throwIfAborted();
		directory = null;
	}
	return {
		title: state.q
			? t("authors.communitySearchDocTitle", "$1 — Community — Toolhub", state.q)
			: t("authors.communityDocTitle", "Community directory — Toolhub"),
		html: `<div class="container page people-page community-directory">
			${communityHeader()}
			<div class="browse">
				${directorySidebar(state)}
				<div class="browse__main">
					<div class="browse__bar">
						<span class="browse__count" aria-live="polite">${directory ? communityResultSummary(directory, state) : t("authors.directoryResults", "Directory results")}</span>
						${directoryResultControls(state)}
					</div>
					${directory ? accountEvidenceNotice(directory.accountSync) : ""}
					<div data-people-results>${directory ? communityDirectoryResults(directory, state) : peopleSearchError()}</div>
				</div>
			</div>
		</div>`,
		mount() {
			const legacyView = new URLSearchParams(location.search).get("view");
			if (legacyView) history.replaceState({}, "", peopleDirectoryHref(state));
			const form = /** @type {HTMLFormElement | null} */ ($("[data-people-search]"));
			const showLoading = () => {
				const target = $("[data-people-results]");
				if (target) {
					target.innerHTML = `<p class="signin-note" role="status" aria-live="polite">${t("authors.searching", "Searching…")}</p>`;
				}
			};
			const navigateFromForm = () => {
				if (!form) return;
				const data = new FormData(form);
				const pageSize = /** @type {HTMLSelectElement | null} */ ($("#people-page-size"));
				const ordering = /** @type {HTMLSelectElement | null} */ ($("#people-sort"));
				navigateTo(
					peopleDirectoryHref({
						q: String(data.get("q") || "").trim(),
						page: 1,
						pageSize: resolvePageSize(pageSize?.value ?? null),
						role: choice(String(data.get("role") || ""), PEOPLE_ROLES),
						verification: choice(String(data.get("verification") || ""), PEOPLE_VERIFICATIONS),
						activity: choice(String(data.get("activity") || ""), PEOPLE_ACTIVITIES),
						contributor: String(data.get("contributor") || "") === "observed",
						project: String(data.get("project") || "")
							.trim()
							.slice(0, 255),
						ordering: choice(ordering?.value || "", PEOPLE_ORDERINGS, "relevance"),
						accountId: ""
					}),
					{ beforeNavigate: showLoading }
				);
			};
			form?.addEventListener("submit", (event) => {
				event.preventDefault();
				navigateFromForm();
			});
			form?.querySelectorAll("[data-people-auto]").forEach((control) =>
				control.addEventListener("change", navigateFromForm)
			);
			$("#people-sort")?.addEventListener("change", navigateFromForm);
			$("#people-page-size")?.addEventListener("change", navigateFromForm);
			$("[data-people-pager]")?.addEventListener("click", (event) => {
				const button = event.target instanceof Element ? event.target.closest("[data-page]") : null;
				if (!button) return;
				navigateTo(
					peopleDirectoryHref({
						...state,
						page: positiveInteger(button.getAttribute("data-page"), state.page)
					}),
					{ beforeNavigate: showLoading }
				);
			});
			$("[data-people-retry]")?.addEventListener("click", () => {
				showLoading();
				window.dispatchEvent(new Event("toolhub:navigate"));
			});
		},
		styles: [STYLESHEET]
	};
}

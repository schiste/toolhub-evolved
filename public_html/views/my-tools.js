// SPDX-License-Identifier: GPL-3.0-or-later
import { sectionResult } from "../lib/core/section-result.js";
import { accountTools } from "../lib/core/account-api.js";
import { readRelationships } from "../lib/core/tool-records.js";
import { isJsonArray, isJsonRecord } from "../lib/core/json.js";
import { esc, safeHttpUrl, textAttrs } from "../lib/core/dom.js";
import { toolBatch } from "../lib/core/tool-normalizer.js";
import { relationshipLabel } from "../lib/core/claims.js";
import { fmt, relativeTime, t, timeTag } from "../lib/core/i18n.js";
import { toolHref } from "../lib/core/routing.js";
import { USER } from "../lib/core/session.js";
import { invalidUrlNotice } from "../lib/atoms/labels.js";
import { accountEmptyState, accountWorkbenchPage } from "../lib/organisms/account-workbench.js";
import { pagedGrid } from "../lib/organisms/grid.js";
import { sourceAnalysisWorkspace } from "../lib/organisms/source-analysis.js";
import { wikiUserScriptOwnerEditsWorkspace } from "../lib/organisms/wiki-user-script-owner-edits.js";
import { buildToolinfoGeneratorEntries, toolinfoGeneratorWorkspace } from "../lib/organisms/toolinfo-generator.js";
import { toolRegistrationWorkspace } from "./toolforms.js";

/* Split out of organisms.css; the router preloads it alongside this module. */
export const STYLESHEET = "/styles/my-tools.css";

const AUTHOR_CLAIM_TOOLFORGE_MAINTAINER = "toolforge_maintainer";
const AUTHOR_CLAIM_SIGNED_TOOLINFO = "signed_toolinfo";
const AUTHOR_CLAIM_TOOLINFO_URL_CONTROL = "toolinfo_url_control";
const AUTHOR_CLAIM_AUTHOR_DISPLAY_NAME = "author_display_name";

/** @param {unknown} claim */
function authorClaimBadge(claim) {
	if (!isJsonRecord(claim)) return null;
	const method = claim.verificationMethod || "";
	const isVerified = claim.isVerified === true || claim.verificationStatus === "verified";
	if (isVerified && method === AUTHOR_CLAIM_TOOLFORGE_MAINTAINER) {
		return {
			label: t("accountTools.verifiedToolforgeMaintainer", "Verified: Toolforge maintainer"),
			className: "review-approved"
		};
	}
	if (isVerified && method === AUTHOR_CLAIM_SIGNED_TOOLINFO) {
		return {
			label: t("accountTools.verifiedSignedToolinfo", "Verified: signed toolinfo"),
			className: "review-approved"
		};
	}
	if (isVerified && method === AUTHOR_CLAIM_TOOLINFO_URL_CONTROL) {
		return {
			label: t("accountTools.verifiedToolinfoControl", "Verified: toolinfo URL control"),
			className: "review-approved"
		};
	}
	if (method === AUTHOR_CLAIM_AUTHOR_DISPLAY_NAME) {
		return {
			label: t("accountTools.unverifiedAuthorName", "Unverified author name"),
			className: "review-pending"
		};
	}
	return null;
}

/**
 * @param {unknown} claims
 * @param {boolean} verified
 * @returns {AuthorVerificationBadge}
 */
function strongestAuthorClaimBadge(claims, verified) {
	for (const claim of isJsonArray(claims) ? claims : []) {
		const badge = authorClaimBadge(claim);
		if (badge?.className === "review-approved") return badge;
	}
	if (verified) return { label: t("accountTools.verified", "Verified"), className: "review-approved" };
	for (const claim of isJsonArray(claims) ? claims : []) {
		const badge = authorClaimBadge(claim);
		if (badge) return badge;
	}
	return { label: t("accountTools.unverifiedAuthorName", "Unverified author name"), className: "review-pending" };
}

/**
 * @param {unknown} items
 * @param {boolean} verified
 * @param {Record<string, ToolinfoSource>} sourcesByTool
 * @param {(row: unknown) => Tool} normalize
 */
function resolvedTools(items, verified, sourcesByTool, normalize) {
	return (isJsonArray(items) ? items : [])
		.map((item) => {
			if (!isJsonRecord(item) || !isJsonRecord(item.tool)) return null;
			const tool = normalize(item.tool);
			tool.authorVerified = verified;
			tool.authorVerificationBadges = [strongestAuthorClaimBadge(item.claims, verified)];
			tool.accountRelationships = readRelationships(item.relationships);
			tool.toolinfoDiscovery = readDiscovery(item.toolinfoDiscovery);
			tool.toolinfoSource = readSource(tool.name, item.toolinfoSource) || sourcesByTool[tool.name];
			tool.toolforgeProjects = isJsonArray(item.toolforgeProjects)
				? item.toolforgeProjects.filter((project) => typeof project === "string")
				: [];
			tool.canonicalRecord = structuredClone(item.tool);
			return tool;
		})
		.filter((tool) => tool !== null);
}

/** @param {Tool} tool */
function accountRelationshipCell(tool) {
	/** @type {Set<"author" | "maintainer">} */
	const roles = new Set();
	for (const relationship of tool.accountRelationships || []) {
		const role = relationship.requestedRelationship || relationship.type || "";
		if (role === "author" || role === "maintainer") roles.add(role);
	}
	const ordered = /** @type {const} */ (["maintainer", "author"]).filter((role) => roles.has(role));
	if (ordered.length === 0) {
		return `<span class="recent-table__muted">${t("accountTools.relationshipUnavailable", "Relationship unavailable")}</span>`;
	}
	return `<div class="account-tools__badges">${ordered
		.map((role) => `<span class="sync-badge">${esc(relationshipLabel(role))}</span>`)
		.join("")}</div>`;
}

/** @param {Tool} tool */
function toolVerificationBadges(tool) {
	const badges = Array.isArray(tool.authorVerificationBadges)
		? tool.authorVerificationBadges
		: [
				{
					label:
						tool.authorVerificationLabel ||
						t("accountTools.unverifiedAuthorName", "Unverified author name"),
					className: tool.authorVerified ? "review-approved" : "review-pending"
				}
			];
	return `<div class="account-tools__badges">${badges
		.map((badge) => `<span class="sync-badge sync-badge--${esc(badge.className)}">${esc(badge.label)}</span>`)
		.join("")}</div>`;
}

/** @param {ToolinfoDiscovery | undefined} discovery */
function toolinfoDiscoveryCell(discovery) {
	const status = discovery?.status || "pending";
	if (status === "found" && discovery?.toolinfoUrl) {
		const method =
			discovery.method === "sitemap"
				? t("accountTools.toolinfoFoundSitemap", "Found in sitemap")
				: t("accountTools.toolinfoFoundRoot", "Found at root");
		const url = safeHttpUrl(discovery.toolinfoUrl);
		return `<div class="account-tools__toolinfo">
			<span class="sync-badge sync-badge--review-approved">${esc(method)}</span>
			${url ? `<a href="${url}" target="_blank" rel="noopener nofollow">${esc(discovery.toolinfoUrl)}</a>` : invalidUrlNotice(t("accountTools.toolinfoUrlLabel", "toolinfo.json URL"), discovery.toolinfoUrl)}
		</div>`;
	}
	if (status === "not_found") {
		return `<div class="account-tools__toolinfo">
			<span class="sync-badge sync-badge--sync-error">${t("accountTools.toolinfoNotFound", "toolinfo.json not found")}</span>
			${discovery?.checkedAt ? `<span class="recent-table__muted">${timeTag(discovery.checkedAt)}</span>` : ""}
		</div>`;
	}
	if (status === "error") {
		const error = discovery?.lastError || t("accountTools.toolinfoCheckFailed", "Check failed");
		return `<div class="account-tools__toolinfo">
				<span class="sync-badge sync-badge--sync-error">${t("accountTools.toolinfoCheckFailed", "Check failed")}</span>
				<span class="recent-table__muted">${esc(error)}</span>
			</div>`;
	}
	if (status === "no_url") {
		return `<div class="account-tools__toolinfo">
				<span class="sync-badge sync-badge--review-pending">${t("accountTools.toolinfoNoUrl", "No homepage URL")}</span>
				${discovery?.lastError ? `<span class="recent-table__muted">${esc(discovery.lastError)}</span>` : ""}
			</div>`;
	}
	return `<div class="account-tools__toolinfo">
			<span class="sync-badge sync-badge--review-pending">${t("accountTools.toolinfoPending", "Queued for discovery")}</span>
		</div>`;
}

/** @param {ToolinfoDiscovery | undefined} discovery @param {{ hideFailures?: boolean }} [options] */
function selfHostedDiscoveryLine(discovery, options = {}) {
	const status = discovery?.status || "pending";
	if (status === "found" && discovery?.toolinfoUrl) {
		const method =
			discovery.method === "sitemap"
				? t("accountTools.selfHostedFoundSitemap", "Self-hosted check: found in sitemap")
				: t("accountTools.selfHostedFoundRoot", "Self-hosted check: found at root");
		return `<span class="recent-table__muted">${esc(method)}</span>`;
	}
	if (options.hideFailures) return "";
	if (status === "not_found") {
		return `<span class="recent-table__muted">${t("accountTools.selfHostedNotFound", "Self-hosted check: toolinfo.json not found")}</span>`;
	}
	if (status === "error") {
		return `<span class="recent-table__muted">${esc(discovery?.lastError || t("accountTools.selfHostedFailed", "Self-hosted check failed"))}</span>`;
	}
	if (status === "no_url") {
		return `<span class="recent-table__muted">${t("accountTools.selfHostedNoUrl", "Self-hosted check: no homepage URL")}</span>`;
	}
	return `<span class="recent-table__muted">${t("accountTools.selfHostedPending", "Self-hosted check queued")}</span>`;
}

/** @param {ToolinfoSource | undefined} source @param {ToolinfoDiscovery | undefined} discovery */
function toolinfoEvidenceCell(source, discovery) {
	if (!source?.sourceUrl) return toolinfoDiscoveryCell(discovery);
	const fetchedTime = relativeTime(source.lastFetchedAt);
	const fetched = fetchedTime ? t("accountTools.sourceFetched", "fetched $1", fetchedTime) : "";
	const count =
		typeof source.itemCount === "number" && source.itemCount > 0
			? t("accountTools.sourceToolCount", "$1 {{PLURAL:$2|tool|tools}}", fmt(source.itemCount), source.itemCount)
			: "";
	const sourceLabel = source.sourceLabel || t("accountTools.sourceUnknown", "Official crawler feed");
	const sourceDetails = [source.sourceKind || "official", count, fetched].filter(Boolean).join(" · ");
	const tooltip = t(
		"accountTools.sourceTooltip",
		"$1: $2",
		sourceLabel,
		sourceDetails || t("accountTools.sourceOfficial", "official")
	);
	return `<div class="account-tools__toolinfo">
		<span class="sync-badge sync-badge--official account-tools__source-badge" title="${esc(tooltip)}" aria-label="${esc(tooltip)}">${t("accountTools.officialCrawlerSource", "Official crawler source")}</span>
		${selfHostedDiscoveryLine(discovery, { hideFailures: true })}
	</div>`;
}

/** @param {Tool} tool */
function toolRow(tool, generatorKey = "") {
	const hasType = Boolean(tool.toolType);
	const type = tool.toolType || t("accountTools.noType", "No type");
	const when =
		timeTag(tool.modified) || `<span class="recent-table__muted">${t("accountTools.notUpdated", "Unknown")}</span>`;
	const toolUrl = safeHttpUrl(tool.url);
	return `<tr>
		<td data-label="${t("accountTools.tool", "Tool")}">
			<a class="account-records__title" href="${toolHref(tool.name)}">
				<strong${textAttrs(tool.title, tool.titleLanguage)}>${esc(tool.title)}</strong>
				<span class="recent-table__id">${esc(tool.name)}</span>
			</a>
		</td>
		<td data-label="${t("accountTools.yourRelationship", "Your relationship")}">${accountRelationshipCell(tool)}</td>
		<td data-label="${t("accountTools.verification", "Verification")}">${toolVerificationBadges(tool)}</td>
		<td data-label="${t("accountTools.metadataSource", "Metadata source")}">${toolinfoEvidenceCell(tool.toolinfoSource, tool.toolinfoDiscovery)}</td>
		<td data-label="${t("accountTools.type", "Type")}">${hasType ? esc(type) : `<span class="recent-table__muted">${esc(type)}</span>`}</td>
		<td data-label="${t("accountTools.updated", "Updated")}">${when}</td>
		<td data-label="${t("accountTools.actions", "Actions")}">
			<div class="account-records__actions">
				<a href="${toolHref(tool.name)}">${t("accountTools.view", "View")}</a>
				${toolUrl ? `<a href="${toolUrl}" target="_blank" rel="noopener nofollow">${t("accountTools.open", "Open")}</a>` : ""}
				${generatorKey ? `<button type="button" class="account-records__action" data-toolinfo-open="${esc(generatorKey)}">${t("accountTools.generateToolinfo", "Create toolinfo.json")}</button>` : ""}
			</div>
		</td>
	</tr>`;
}

/** @param {Tool[]} tools */
function toolsTable(tools, generatorKeys = new Map(), actions = "") {
	if (tools.length === 0) {
		return accountEmptyState({
			iconName: "tools",
			title: t("accountTools.emptyTitle", "No maintained tools found"),
			body: t("accountTools.empty", "No Toolhub tools list this account as an author or maintainer."),
			action: actions
		});
	}
	return `<div class="account-records__table-wrap">
		<table class="account-records__table">
			<caption class="skip-label">${t("accountTools.tableCaption", "My tools")}</caption>
			<colgroup>
				<col class="account-records__col--tool" />
				<col class="account-records__col--owner" />
				<col class="account-records__col--verification" />
				<col class="account-records__col--source" />
				<col class="account-records__col--type" />
				<col class="account-records__col--updated" />
				<col class="account-records__col--actions" />
			</colgroup>
			<thead><tr>
				<th scope="col">${t("accountTools.tool", "Tool")}</th>
				<th scope="col">${t("accountTools.yourRelationship", "Your relationship")}</th>
				<th scope="col">${t("accountTools.verification", "Verification")}</th>
				<th scope="col">${t("accountTools.metadataSource", "Metadata source")}</th>
				<th scope="col">${t("accountTools.type", "Type")}</th>
				<th scope="col">${t("accountTools.updated", "Updated")}</th>
				<th scope="col">${t("accountTools.actions", "Actions")}</th>
			</tr></thead>
			<tbody>${tools.map((tool) => toolRow(tool, generatorKeys.get(tool.name) || "")).join("")}</tbody>
		</table>
	</div>`;
}

/** @param {string} name @param {unknown} source @returns {ToolinfoSource|undefined} */
function readSource(name, source) {
	if (!isJsonRecord(source) || typeof source.sourceUrl !== "string") return undefined;
	return {
		toolName: name,
		sourceUrl: source.sourceUrl,
		sourceLabel: typeof source.sourceLabel === "string" ? source.sourceLabel : "",
		sourceKind: typeof source.sourceKind === "string" ? source.sourceKind : "",
		lastFetchedAt: typeof source.lastFetchedAt === "string" ? source.lastFetchedAt : undefined,
		itemCount: typeof source.itemCount === "number" ? source.itemCount : undefined
	};
}
/** @param {unknown} value @returns {ToolinfoDiscovery} */
function readDiscovery(value) {
	if (!isJsonRecord(value) || typeof value.status !== "string") return { status: "pending" };
	return {
		status: value.status,
		method: typeof value.method === "string" ? value.method : undefined,
		toolUrl: typeof value.toolUrl === "string" ? value.toolUrl : undefined,
		toolinfoUrl: typeof value.toolinfoUrl === "string" ? value.toolinfoUrl : undefined,
		checkedAt: typeof value.checkedAt === "string" ? value.checkedAt : undefined,
		lastError: typeof value.lastError === "string" ? value.lastError : undefined
	};
}

/** @param {AbortSignal} [signal] */
async function myTools(signal) {
	const data = await accountTools(signal);
	if (!data) throw new Error("resolver unavailable");
	/** @type {Record<string,ToolinfoSource>} */
	const sourcesByTool = Object.create(null);
	if (isJsonRecord(data.toolinfoSources)) {
		for (const [name, source] of Object.entries(data.toolinfoSources)) {
			const record = readSource(name, source);
			if (record) sourcesByTool[name] = record;
		}
	}
	const tools = /** @type {Tool[]} */ ([]);
	const seen = new Set();
	const batch = toolBatch();
	for (const tool of resolvedTools(data.verified, true, sourcesByTool, batch.normalizeTool)) {
		tools.push(tool);
		seen.add(tool.name);
	}
	for (const tool of resolvedTools(data.possible, false, sourcesByTool, batch.normalizeTool)) {
		if (seen.has(tool.name)) continue;
		tools.push(tool);
	}
	return { tools, payload: data };
}

/** @param {AbortSignal} [signal] */
export async function viewMyTools(signal) {
	const result = await sectionResult(() => myTools(signal));
	signal?.throwIfAborted();
	// The registration and generator workspaces stay usable during a failed read.
	const tools = result.status === "ready" ? result.data.tools : [];
	/** @type {Record<string, unknown>} */
	const payload = result.status === "ready" ? result.data.payload : {};
	const registration = toolRegistrationWorkspace();
	const sourceAnalysis = sourceAnalysisWorkspace();
	const wikiUserScripts = wikiUserScriptOwnerEditsWorkspace();
	const generatorEntries = buildToolinfoGeneratorEntries(tools, payload);
	const generator = toolinfoGeneratorWorkspace(generatorEntries, {
		displayName:
			(isJsonRecord(payload.person) &&
				typeof payload.person.displayName === "string" &&
				payload.person.displayName) ||
			USER.name,
		wikiUsername:
			(isJsonRecord(payload.identities) &&
				typeof payload.identities.wikiUsername === "string" &&
				payload.identities.wikiUsername) ||
			(typeof payload.username === "string" && payload.username) ||
			USER.name
	});
	const records = pagedGrid("records", tools, (rows) =>
		result.status === "failed"
			? accountEmptyState({
					iconName: "tools",
					title: t("accountTools.loadFailedTitle", "Tools could not be loaded"),
					body: t("accountTools.loadFailed", "Unable to load your Toolhub tools right now.")
				})
			: toolsTable(rows, generator.entryKeyByTool)
	);
	const html = accountWorkbenchPage({
		active: "tools",
		title: t("accountTools.title", "My tools"),
		intro: t(
			"accountTools.intro",
			"Review Toolhub tools where $1 is listed as author or maintainer, register toolinfo sources, and manage local submissions.",
			USER.name
		),
		className: "account-records account-tools at",
		body: `${records.html}${wikiUserScripts.html}${generator.html}${registration.html}${sourceAnalysis.html}`
	});
	return {
		title: t("accountTools.docTitle", "My tools - Toolhub"),
		html,
		mount() {
			records.mount?.();
			generator.mount();
			registration.mount();
			sourceAnalysis.mount();
			wikiUserScripts.mount();
		},
		styles: [STYLESHEET]
	};
}

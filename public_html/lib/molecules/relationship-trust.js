// SPDX-License-Identifier: GPL-3.0-or-later
import {
	claimStatusLabel,
	evidenceMethodLabel,
	evidenceSourceLabel,
	identityQualityLabel,
	relationshipLabel,
	relationshipTrust
} from "../core/claims.js";
import { isJsonArray, isJsonRecord } from "../core/json.js";
import { esc } from "../core/dom.js";
import { t, timeTag } from "../core/i18n.js";

/** @param {Record<string,unknown>} evidence */
function evidenceRow(evidence) {
	const checked =
		typeof evidence.checkedAt === "string" && evidence.checkedAt
			? `<span>${t("peopleEvidence.lastChecked", "Last checked")} ${timeTag(evidence.checkedAt)}</span>`
			: `<span>${t("peopleEvidence.checkDateUnknown", "Check date unavailable")}</span>`;
	const expires =
		typeof evidence.expiresAt === "string" && evidence.expiresAt
			? `<span>${t("peopleEvidence.validUntil", "Valid until")} ${timeTag(evidence.expiresAt)}</span>`
			: "";
	return `<li>
		<strong>${esc(evidenceSourceLabel(typeof evidence.source === "string" ? evidence.source : ""))}</strong>
		<span>${esc(evidenceMethodLabel(typeof evidence.method === "string" ? evidence.method : ""))}</span>
		${checked}${expires}
	</li>`;
}

/** @param {unknown} relationship */
export function relationshipTrustMarkup(relationship) {
	if (!isJsonRecord(relationship) || (relationship.type !== "author" && relationship.type !== "maintainer")) {
		return "";
	}
	const presentation = relationshipTrust(relationship);
	const evidence = isJsonArray(relationship.evidence) ? relationship.evidence.filter(isJsonRecord) : [];
	const evidenceCount = Number(relationship.evidenceCount) || evidence.length;
	const confidence = Math.max(0, Math.min(100, Number(relationship.confidence) || 0));
	const identityBasis = evidence.find(
		(item) => typeof item.identityBasis === "string" && item.identityBasis
	)?.identityBasis;
	const authority =
		relationship.toolhubCanonical === true
			? t("peopleEvidence.canonicalToolhub", "Canonical catalog source: Toolhub")
			: t("peopleEvidence.evolvedAuthority", "Relationship evidence maintained by Toolhub Evolved");
	const evidenceList =
		evidence.length > 0
			? `<ul class="relationship-trust__evidence">${evidence.map((item) => evidenceRow(item)).join("")}</ul>`
			: `<p class="relationship-trust__empty">${t("peopleEvidence.noPublicEvidence", "No public evidence details are available.")}</p>`;

	return `<div class="relationship-trust relationship-trust--${presentation.tone}">
		<div class="relationship-trust__head">
			<span class="relationship-trust__badge">${esc(presentation.label)}</span>
			<span class="relationship-trust__role">${esc(relationshipLabel(relationship.type))}</span>
		</div>
		<details class="relationship-trust__details">
			<summary>${t("peopleEvidence.disclosure", "Evidence and verification details")}</summary>
			<dl class="relationship-trust__facts">
				<div><dt>${t("peopleEvidence.status", "Status")}</dt><dd>${esc(claimStatusLabel((typeof relationship.status === "string" && relationship.status) || "unverified"))}</dd></div>
				<div><dt>${t("peopleEvidence.confidence", "Confidence")}</dt><dd>${confidence}/100</dd></div>
				<div><dt>${t("peopleEvidence.observations", "Evidence observations")}</dt><dd>${evidenceCount}</dd></div>
				<div><dt>${t("peopleEvidence.authority", "Authority")}</dt><dd>${esc(authority)}</dd></div>
				${typeof identityBasis === "string" ? `<div><dt>${t("peopleEvidence.identityBasis", "Identity basis")}</dt><dd>${esc(identityQualityLabel(identityBasis))}</dd></div>` : ""}
			</dl>
			${evidenceList}
		</details>
	</div>`;
}

# SPDX-License-Identifier: GPL-3.0-or-later
"""Pure response serializers shared by the /v1 resource modules."""

from __future__ import annotations

from typing import TYPE_CHECKING, TypedDict

from backend.author_claims import claim_payload as author_claim_payload
from backend.author_claims import public_key_fingerprint
from backend.models import ToolHealthTarget, ToolMedia, ToolRecord, ToolThanks
from backend.sync import (
    REVIEW_APPROVED,
    REVIEW_OPEN,
    REVIEW_PENDING,
    SOURCE_LOCAL,
    SYNC_ERROR,
    SYNC_EVOLVED_REAL,
    SYNC_LOCAL_DRAFT,
    SYNC_LOCAL_FALLBACK,
    SYNC_OFFICIAL,
    clean_review_status,
    public_owner_proof,
)
from backend.v1_contracts import VISIBILITY_PRIVATE, VISIBILITY_PUBLIC

if TYPE_CHECKING:
    from datetime import datetime

    from backend.models import (
        CatalogCuration,
        CrawlerUrl,
        SourceAnalysisReport,
        ToolAuthorClaim,
        ToolAuthorKey,
        ToolList,
    )


def iso(dt: datetime | None) -> str:
    """Naive-UTC column value → ISO-8601 with the Z suffix the SPA emits."""
    return dt.isoformat(timespec="seconds") + "Z" if dt else ""


def media_payload(row: ToolMedia) -> dict:
    return {
        "id": row.id,
        "toolName": row.tool_name,
        "url": row.url,
        "title": row.title,
        "license": row.license,
        "source": row.source,
        "reviewStatus": clean_review_status(row.review_status, REVIEW_PENDING),
        "syncStatus": row.sync_status or SYNC_EVOLVED_REAL,
        "syncLabel": sync_label(row.sync_status or SYNC_EVOLVED_REAL),
        "createdAt": iso(row.created_at),
    }


def sync_label(status: str | None) -> str:
    labels = {
        SYNC_OFFICIAL: "Official Toolhub",
        SYNC_LOCAL_DRAFT: "Local draft",
        SYNC_LOCAL_FALLBACK: "Local fallback",
        SYNC_EVOLVED_REAL: "Evolved data",
        SYNC_ERROR: "Sync error",
    }
    return labels.get(status or "", "Local draft")


def with_common_meta(payload: dict, row: object, *, include_official_id: bool = False) -> dict:
    """Attach provenance fields without disturbing legacy payload shapes."""
    out = dict(payload)
    source = getattr(row, "source", None) or SOURCE_LOCAL
    status = getattr(row, "sync_status", None) or SYNC_LOCAL_DRAFT
    out["source"] = source
    out["syncStatus"] = status
    out["syncLabel"] = sync_label(status)
    if last_synced_at := getattr(row, "last_synced_at", None):
        out["lastSyncedAt"] = iso(last_synced_at)
    if last_error := getattr(row, "last_error", None):
        out["lastError"] = last_error
    if include_official_id and (official_list_id := getattr(row, "official_list_id", None)) is not None:
        out["officialId"] = official_list_id
    if include_official_id and (official_crawler_url_id := getattr(row, "official_crawler_url_id", None)) is not None:
        out["officialId"] = official_crawler_url_id
        out["id"] = official_crawler_url_id
    if last_toolhub_response := getattr(row, "last_toolhub_response", None):
        out["toolhubResponse"] = last_toolhub_response
    if validation_errors := getattr(row, "validation_errors", None):
        out["validationErrors"] = validation_errors
    return out


def list_payload(row: ToolList) -> dict:
    return with_common_meta(
        {
            "id": row.client_id,
            "title": row.title,
            "description": row.description,
            "tools": row.tools,
            "created": iso(row.created_at),
            "modified": iso(row.modified_at),
        },
        row,
        include_official_id=True,
    )


def crawler_url_payload(row: CrawlerUrl) -> dict:
    return with_common_meta(
        {
            "url": row.url,
            "added": iso(row.added_at),
            "localId": row.id,
            "enabled": row.enabled,
            "lastCheckedAt": iso(row.last_checked_at),
            "lastStatus": row.last_status or "",
        },
        row,
        include_official_id=True,
    )


def local_tool_is_public(row: ToolRecord) -> bool:
    """Public Evolved records are searchable/feedable; private drafts are not."""
    record = row.record if isinstance(row.record, dict) else {}
    is_public = row.visibility == VISIBILITY_PUBLIC or record.get("origin") == "crawler"
    return is_public and clean_review_status(getattr(row, "review_status", None), REVIEW_PENDING) == REVIEW_APPROVED


def tool_record_payload(row: ToolRecord) -> dict:
    record = row.record if isinstance(row.record, dict) else {}
    out = with_common_meta(record, row)
    out["visibility"] = row.visibility or VISIBILITY_PRIVATE
    out["reviewStatus"] = clean_review_status(getattr(row, "review_status", None), REVIEW_PENDING)
    if row.official_name:
        out["officialName"] = row.official_name
    if row.last_toolhub_response:
        out["toolhubResponse"] = row.last_toolhub_response
    if row.validation_errors:
        out["validationErrors"] = row.validation_errors
    return out


def health_target_payload(row: ToolHealthTarget) -> dict:
    return {
        "id": row.id,
        "toolName": row.tool_name,
        "targetUrl": row.target_url,
        "enabled": row.enabled,
        "reviewStatus": clean_review_status(row.review_status, REVIEW_PENDING),
        "lastCheckedAt": iso(row.last_checked_at),
        "lastStatus": row.last_status or "",
        "lastError": row.last_error or "",
        "source": SOURCE_LOCAL,
        "syncStatus": row.sync_status or SYNC_EVOLVED_REAL,
        "syncLabel": sync_label(row.sync_status or SYNC_EVOLVED_REAL),
        "createdAt": iso(row.created_at),
    }


def thanks_payload(row: ToolThanks) -> dict:
    return {
        "id": row.id,
        "toolName": row.tool_name,
        "active": row.active,
        "reviewStatus": clean_review_status(row.review_status, REVIEW_APPROVED),
        "source": SOURCE_LOCAL,
        "syncStatus": row.sync_status or SYNC_EVOLVED_REAL,
        "syncLabel": sync_label(row.sync_status or SYNC_EVOLVED_REAL),
        "createdAt": iso(row.created_at),
        "updatedAt": iso(row.updated_at),
    }


class _ModerationItem(TypedDict):
    """Public moderation envelope with a mutable resource payload."""

    kind: str
    id: int
    data: dict[str, object]


def moderation_item(
    kind: str, row: CatalogCuration | ToolRecord | ToolHealthTarget | ToolMedia | ToolThanks
) -> _ModerationItem:
    """Serialize a moderation resource using the builder for its model."""
    data: dict[str, object]
    if isinstance(row, ToolRecord):
        expected, data = "tool-records", tool_record_payload(row)
    elif isinstance(row, ToolHealthTarget):
        expected, data = "health-targets", health_target_payload(row)
    elif isinstance(row, ToolMedia):
        expected, data = "media", media_payload(row)
    elif isinstance(row, ToolThanks):
        expected, data = "thanks", thanks_payload(row)
    else:
        expected = "catalog-curations"
        data = {
            "id": row.id,
            "toolName": row.tool_name,
            "patch": row.patch,
            "rationale": row.rationale,
            "reviewStatus": row.review_status,
            "editKind": row.edit_kind or "community",
            "ownerProof": public_owner_proof(row.owner_proof),
            "baseValues": row.base_values if isinstance(row.base_values, dict) else {},
            "baseSourceValues": row.base_source_values if isinstance(row.base_source_values, dict) else {},
            "createdByUserId": row.created_by_user_id,
            "createdAt": iso(row.created_at),
            "modifiedAt": iso(row.modified_at),
            "reviewedAt": iso(row.reviewed_at),
        }
    if kind != expected:
        raise KeyError(kind)
    return {"kind": kind, "id": row.id, "data": data}


def claim_payload(row: ToolAuthorClaim) -> dict:
    """Serialize one stored author claim into the resolver response contract."""
    return author_claim_payload(row)


def author_key_payload(row: ToolAuthorKey) -> dict:
    """Serialize one registered public key for account export."""
    return {
        "keyId": row.key_id,
        "algorithm": row.algorithm,
        "fingerprint": public_key_fingerprint(row.public_key),
        "publicKey": row.public_key,
        "createdAt": iso(row.created_at),
        "revokedAt": iso(row.revoked_at),
        "lastUsedAt": iso(row.last_used_at),
    }


def source_analysis_payload(row: SourceAnalysisReport) -> dict:
    """Serialize one source-analysis report without raw submitted source."""
    report = row.report if isinstance(row.report, dict) else {}
    return {
        "id": row.id,
        "toolName": row.tool_name or "",
        "sourceLabel": row.source_label or "",
        "reviewStatus": clean_review_status(row.review_status, REVIEW_OPEN),
        "reviewNotes": row.review_notes or "",
        "createdAt": iso(row.created_at),
        "reviewedAt": iso(row.reviewed_at),
        "source": row.source or SOURCE_LOCAL,
        "syncStatus": row.sync_status or SYNC_EVOLVED_REAL,
        "syncLabel": sync_label(row.sync_status or SYNC_EVOLVED_REAL),
        "report": report,
    }

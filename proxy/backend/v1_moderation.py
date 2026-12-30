# SPDX-License-Identifier: GPL-3.0-or-later
"""The /v1/moderation/* endpoints, split out of backend/v1.py.

URL paths are unchanged; only the Flask endpoint names move under their
own blueprint. Shared policy has an explicit owner, while the compatibility
adapter preserves provider patch points for existing integrations.
"""

from typing import TypeAlias

from flask import Blueprint, Response, jsonify, request
from sqlalchemy import select
from sqlalchemy.orm import Session

from backend import (
    authz,
    catalog_projection,
    db,
    people_reconcile,
)
from backend import v1_common as common
from backend.models import (
    CanonicalToolCache,
    CatalogCuration,
    Person,
    PersonReconciliationConflict,
    PersonReconciliationMapping,
    ToolHealthTarget,
    ToolMedia,
    ToolRecord,
    ToolThanks,
    utcnow,
)
from backend.request_body import json_object
from backend.security import login_required, write_guard
from backend.sync import (
    CURATION_KIND_WIKI_USERSCRIPT_OWNER,
    REVIEW_APPROVED,
    REVIEW_PENDING,
    SOURCE_LOCAL,
    SYNC_EVOLVED_REAL,
)
from backend.v1_policy import MODERATION_KINDS, MODERATION_MODELS, PUBLIC_REVIEW_STATUSES

v1_moderation_bp = Blueprint("v1_moderation", __name__)
PEOPLE_CONFLICT_STATUSES = {"pending", "resolved", "dismissed"}


def _people_mapping_payload(
    row: PersonReconciliationMapping,
    source: Person | None,
    target: Person | None,
) -> dict[str, object]:
    return {
        "id": row.id,
        "decision": row.decision,
        "reason": row.reason,
        "confidence": row.confidence,
        "source": {
            "personId": source.public_id if source else "",
            "displayName": source.display_name if source else "",
            "canonicalKey": row.source_key,
        },
        "target": {
            "personId": target.public_id if target else "",
            "displayName": target.display_name if target else "",
            "canonicalKey": row.target_key,
        },
        "evidence": row.evidence if isinstance(row.evidence, dict) else {},
        "reviewedByUserId": row.reviewed_by_user_id,
        "reviewedAt": row.reviewed_at.isoformat(timespec="seconds") + "Z" if row.reviewed_at else "",
        "reviewNotes": row.review_notes or "",
        "createdAt": row.created_at.isoformat(timespec="seconds") + "Z" if row.created_at else "",
    }


@v1_moderation_bp.route("/v1/moderation/people-candidates/")
@login_required
def v1_moderation_people_candidates() -> Response:
    """List persisted identity candidates and durable operator decisions."""
    common.require_policy_or_abort(authz.ACTION_OPERATOR)
    decision = str(request.args.get("decision") or people_reconcile.MAPPING_CANDIDATE).strip()
    if decision not in people_reconcile.MAPPING_DECISIONS:
        return common.bad("decision must be candidate, approved, rejected, or split")
    limit = min(max(common.clean_int(request.args.get("limit")) or 50, 1), 100)
    with db.session_scope() as s:
        rows = list(
            s.execute(
                select(PersonReconciliationMapping)
                .where(PersonReconciliationMapping.decision == decision)
                .order_by(
                    PersonReconciliationMapping.confidence.desc(),
                    PersonReconciliationMapping.id,
                )
                .limit(limit)
            ).scalars()
        )
        people = {
            person.id: person
            for person in s.execute(
                select(Person).where(
                    Person.id.in_(
                        {
                            person_id
                            for row in rows
                            for person_id in (row.source_person_id, row.target_person_id)
                            if person_id is not None
                        }
                        or {-1}
                    )
                )
            ).scalars()
        }
        results = [
            _people_mapping_payload(
                row,
                people.get(row.source_person_id) if row.source_person_id is not None else None,
                people.get(row.target_person_id) if row.target_person_id is not None else None,
            )
            for row in rows
        ]
    return jsonify({"count": len(results), "results": results, "decision": decision})


@v1_moderation_bp.route("/v1/moderation/people-candidates/<int:mapping_id>/", methods=["PUT"])
@write_guard
def v1_moderation_people_candidate_update(mapping_id: int) -> Response:
    """Approve, reject, or split one candidate and persist the disposition."""
    user = common.require_policy_or_abort(authz.ACTION_OPERATOR)
    value = json_object()
    if value is None:
        return common.bad("moderation body must be a JSON object")
    decision = str(value.get("decision") or "").strip()
    allowed = people_reconcile.MAPPING_DECISIONS - {people_reconcile.MAPPING_CANDIDATE}
    if decision not in allowed:
        return common.bad("decision must be approved, rejected, or split")
    notes = str(value.get("reviewNotes") or "").strip()[:2000]
    with db.session_scope() as s:
        row = s.get(PersonReconciliationMapping, mapping_id)
        if row is None:
            return common.deny(common.HTTP_NOT_FOUND, "people candidate not found")
        if row.decision != people_reconcile.MAPPING_CANDIDATE:
            return common.deny(common.HTTP_CONFLICT, "people candidate already has a durable decision")
        row.decision = decision
        row.review_notes = notes or None
        row.reviewed_by_user_id = user.id
        row.reviewed_at = utcnow()
        row.updated_at = row.reviewed_at
        try:
            affected_tools = (
                people_reconcile.apply_mapping(s, row) if decision == people_reconcile.MAPPING_APPROVED else 0
            )
        except people_reconcile.PersonReconciliationError as exc:
            s.rollback()
            return common.deny(common.HTTP_CONFLICT, str(exc))
        source = s.get(Person, row.source_person_id) if row.source_person_id is not None else None
        target = s.get(Person, row.target_person_id) if row.target_person_id is not None else None
        payload = _people_mapping_payload(row, source, target)
        common.emit_structured_activity(
            s,
            user,
            action=f"people-candidate-{decision}",
            object_type="people-candidate",
            object_key=str(row.id),
            official_status=SYNC_EVOLVED_REAL,
            payload={"decision": decision, "affectedTools": affected_tools},
        )
    return jsonify({"ok": True, "candidate": payload, "affectedTools": affected_tools})


def _people_conflict_payload(row: PersonReconciliationConflict) -> dict[str, object]:
    return {
        "id": row.id,
        "type": row.conflict_type,
        "label": row.value,
        "status": row.status,
        "details": row.details if isinstance(row.details, dict) else {},
        "runId": row.run_id,
        "reviewedByUserId": row.reviewed_by_user_id,
        "reviewedAt": row.reviewed_at.isoformat(timespec="seconds") + "Z" if row.reviewed_at else "",
        "reviewNotes": row.review_notes or "",
        "lastSeenAt": row.last_seen_at.isoformat(timespec="seconds") + "Z" if row.last_seen_at else "",
        "createdAt": row.created_at.isoformat(timespec="seconds") + "Z" if row.created_at else "",
    }


@v1_moderation_bp.route("/v1/moderation/people-conflicts/")
@login_required
def v1_moderation_people_conflicts() -> Response:
    """List identity ambiguities for Evolved operators without merging them."""
    common.require_policy_or_abort(authz.ACTION_OPERATOR)
    status = str(request.args.get("status") or "pending").strip()
    if status not in PEOPLE_CONFLICT_STATUSES:
        return common.bad("status must be pending, resolved, or dismissed")
    limit = min(max(common.clean_int(request.args.get("limit")) or 50, 1), 100)
    with db.session_scope() as s:
        rows = list(
            s.execute(
                select(PersonReconciliationConflict)
                .where(PersonReconciliationConflict.status == status)
                .order_by(
                    PersonReconciliationConflict.last_seen_at.desc(),
                    PersonReconciliationConflict.id.desc(),
                )
                .limit(limit)
            ).scalars()
        )
        results = [_people_conflict_payload(row) for row in rows]
    return jsonify({"count": len(results), "results": results, "status": status})


@v1_moderation_bp.route("/v1/moderation/people-conflicts/<int:conflict_id>/", methods=["PUT"])
@write_guard
def v1_moderation_people_conflict_update(conflict_id: int) -> Response:
    """Record an operator disposition; identity changes remain a separate audited action."""
    user = common.require_policy_or_abort(authz.ACTION_OPERATOR)
    value = json_object()
    if value is None:
        return common.bad("moderation body must be a JSON object")
    status = str(value.get("status") or "").strip()
    if status not in PEOPLE_CONFLICT_STATUSES:
        return common.bad("status must be pending, resolved, or dismissed")
    notes = str(value.get("reviewNotes") or "").strip()[:2000]
    with db.session_scope() as s:
        row = s.get(PersonReconciliationConflict, conflict_id)
        if row is None:
            return common.deny(common.HTTP_NOT_FOUND, "people conflict not found")
        row.status = status
        row.review_notes = notes or None
        row.reviewed_by_user_id = user.id if status != "pending" else None
        row.reviewed_at = utcnow() if status != "pending" else None
        payload = _people_conflict_payload(row)
        common.emit_structured_activity(
            s,
            user,
            action="people-conflict-reviewed",
            object_type="people-conflict",
            object_key=str(row.id),
            official_status=SYNC_EVOLVED_REAL,
            payload={"status": status, "conflict": payload},
        )
    return jsonify({"ok": True, "conflict": payload})


_ModerationRow: TypeAlias = CatalogCuration | ToolRecord | ToolHealthTarget | ToolMedia | ToolThanks


def _moderation_row(s: Session, kind: str, item_id: int) -> _ModerationRow | None:
    row = s.get(MODERATION_MODELS[kind], item_id)
    return row if isinstance(row, _ModerationRow) else None


def _apply_public_review_status(row: _ModerationRow, reviewer_id: int, review_status: str) -> None:
    row.review_status = review_status
    if isinstance(row, CatalogCuration):
        row.reviewed_by_user_id = reviewer_id
        row.reviewed_at = utcnow()
        row.source = SOURCE_LOCAL
        row.sync_status = SYNC_EVOLVED_REAL
    elif isinstance(row, ToolRecord):
        row.source = SOURCE_LOCAL
        row.sync_status = SYNC_EVOLVED_REAL
        if review_status == REVIEW_APPROVED:
            row.visibility = common.VISIBILITY_PUBLIC
    elif isinstance(row, ToolHealthTarget):
        row.source = SOURCE_LOCAL
        row.sync_status = SYNC_EVOLVED_REAL
    else:
        row.sync_status = SYNC_EVOLVED_REAL


def _moderation_row_visible(kind: str, row: object | None) -> bool:
    if row is None:
        return False
    if getattr(row, "deleted_at", None) is not None:
        return False
    if kind == "tool-records":
        return getattr(row, "visibility", None) == common.VISIBILITY_PUBLIC
    return True


def _public_moderation_item(session: Session, kind: str, row: _ModerationRow) -> dict[str, object]:
    item = common.moderation_item(kind, row)
    if isinstance(row, CatalogCuration) and row.edit_kind == CURATION_KIND_WIKI_USERSCRIPT_OWNER:
        canonical = session.get(CanonicalToolCache, row.tool_name)
        item["data"]["conflictFields"] = catalog_projection.owner_curation_conflicts(canonical, row)
    return dict(item)


def _owner_curation_conflict_response(session: Session, row: _ModerationRow, review_status: str) -> Response | None:
    if (
        not isinstance(row, CatalogCuration)
        or row.edit_kind != CURATION_KIND_WIKI_USERSCRIPT_OWNER
        or review_status != REVIEW_APPROVED
    ):
        return None
    canonical = session.get(CanonicalToolCache, row.tool_name)
    conflict_fields = catalog_projection.owner_curation_conflicts(canonical, row)
    if not conflict_fields:
        return None
    response = jsonify(
        {
            "error": "owner edit conflicts with current wiki census values; submit a fresh revision",
            "conflictFields": conflict_fields,
        }
    )
    response.status_code = common.HTTP_CONFLICT
    return response


@v1_moderation_bp.route("/v1/moderation/public-data/")
@login_required
def v1_moderation_public_data() -> Response:
    """Return pending Evolved-owned public data for reviewer moderation."""
    common.require_policy_or_abort(authz.ACTION_PUBLIC_REVIEW)
    with db.session_scope() as s:
        items = [
            *[
                _public_moderation_item(s, "catalog-curations", row)
                for row in s.execute(
                    select(CatalogCuration)
                    .where(CatalogCuration.deleted_at.is_(None), CatalogCuration.review_status == REVIEW_PENDING)
                    .order_by(CatalogCuration.modified_at.desc(), CatalogCuration.id.desc())
                    .limit(50)
                ).scalars()
            ],
            *[
                common.moderation_item("tool-records", row)
                for row in s.execute(
                    select(ToolRecord)
                    .where(
                        ToolRecord.deleted_at.is_(None),
                        ToolRecord.visibility == common.VISIBILITY_PUBLIC,
                        ToolRecord.review_status == REVIEW_PENDING,
                    )
                    .order_by(ToolRecord.modified_at.desc(), ToolRecord.id.desc())
                    .limit(50)
                ).scalars()
            ],
            *[
                common.moderation_item("health-targets", row)
                for row in s.execute(
                    select(ToolHealthTarget)
                    .where(ToolHealthTarget.deleted_at.is_(None), ToolHealthTarget.review_status == REVIEW_PENDING)
                    .order_by(ToolHealthTarget.created_at.desc(), ToolHealthTarget.id.desc())
                    .limit(50)
                ).scalars()
            ],
            *[
                common.moderation_item("media", row)
                for row in s.execute(
                    select(ToolMedia)
                    .where(ToolMedia.deleted_at.is_(None), ToolMedia.review_status == REVIEW_PENDING)
                    .order_by(ToolMedia.created_at.desc(), ToolMedia.id.desc())
                    .limit(50)
                ).scalars()
            ],
            *[
                common.moderation_item("thanks", row)
                for row in s.execute(
                    select(ToolThanks)
                    .where(ToolThanks.review_status == REVIEW_PENDING)
                    .order_by(ToolThanks.created_at.desc(), ToolThanks.id.desc())
                    .limit(50)
                ).scalars()
            ],
        ]
    return jsonify(
        {
            "source": SOURCE_LOCAL,
            "syncStatus": SYNC_EVOLVED_REAL,
            "syncLabel": common.sync_label(SYNC_EVOLVED_REAL),
            "count": len(items),
            "results": items,
        }
    )


@v1_moderation_bp.route("/v1/moderation/public-data/<kind>/<int:item_id>/", methods=["PUT"])
@write_guard
def v1_moderation_public_data_update(kind: str, item_id: int) -> Response:
    """Apply reviewer moderation to one Evolved-owned public record."""
    if kind not in MODERATION_KINDS:
        return common.deny(common.HTTP_NOT_FOUND, "moderation record not found")
    user = common.require_policy_or_abort(authz.ACTION_PUBLIC_REVIEW)
    value = json_object()
    if value is None:
        return common.bad("moderation body must be a JSON object")
    review_status = value.get("reviewStatus") or value.get("review_status")
    if not isinstance(review_status, str) or review_status not in PUBLIC_REVIEW_STATUSES:
        return common.bad("reviewStatus must be pending, approved, or rejected")
    with db.session_scope() as s:
        row = _moderation_row(s, kind, item_id)
        if not _moderation_row_visible(kind, row):
            return common.deny(common.HTTP_NOT_FOUND, "moderation record not found")
        assert row is not None  # noqa: S101 - visible check excludes None
        if conflict_response := _owner_curation_conflict_response(s, row, str(review_status)):
            return conflict_response
        _apply_public_review_status(row, user.id, str(review_status))
        s.flush()
        item = common.moderation_item(kind, row)
        common.emit_structured_activity(
            s,
            user,
            action="public-data-reviewed",
            object_type=kind,
            object_key=str(item_id),
            official_status=SYNC_EVOLVED_REAL,
            payload={"kind": kind, "reviewStatus": review_status, "item": item},
        )
        projection_name = row.tool_name if isinstance(row, CatalogCuration) else None
    if projection_name:
        catalog_projection.refresh_tool_names([projection_name])
    return jsonify(
        {
            "ok": True,
            "source": SOURCE_LOCAL,
            "syncStatus": SYNC_EVOLVED_REAL,
            "syncLabel": common.sync_label(SYNC_EVOLVED_REAL),
            "item": item,
        }
    )

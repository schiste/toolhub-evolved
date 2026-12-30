# SPDX-License-Identifier: GPL-3.0-or-later
"""Lookup and queue ordering for public moderation and people reconciliation."""

from typing import TypeAlias

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from backend import requested_keys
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
)
from backend.sync import CURATION_KIND_WIKI_USERSCRIPT_OWNER, REVIEW_PENDING, VISIBILITY_PUBLIC

ModerationRow: TypeAlias = CatalogCuration | ToolRecord | ToolHealthTarget | ToolMedia | ToolThanks
MODERATION_MODELS: dict[str, type[ModerationRow]] = {
    "catalog-curations": CatalogCuration,
    "tool-records": ToolRecord,
    "health-targets": ToolHealthTarget,
    "media": ToolMedia,
    "thanks": ToolThanks,
}


def moderation_row(s: Session, kind: str, item_id: int) -> ModerationRow | None:
    model = MODERATION_MODELS[kind]
    if s.get_bind().dialect.name == "sqlite":
        s.execute(
            update(model).where(model.id == item_id).values(id=model.id).execution_options(synchronize_session=False)
        )
    row = s.get(model, item_id, with_for_update=True, populate_existing=True)
    return row if isinstance(row, ModerationRow) else None


def mappings_by_decision(s: Session, decision: str, limit: int) -> list[PersonReconciliationMapping]:
    return list(
        s.execute(
            select(PersonReconciliationMapping)
            .where(PersonReconciliationMapping.decision == decision)
            .order_by(PersonReconciliationMapping.confidence.desc(), PersonReconciliationMapping.id)
            .limit(limit)
        ).scalars()
    )


def people_for_mappings(s: Session, rows: list[PersonReconciliationMapping]) -> list[Person]:
    return list(
        s.execute(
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
    )


def mapping_by_id(s: Session, mapping_id: int) -> PersonReconciliationMapping | None:
    return s.get(PersonReconciliationMapping, mapping_id)


def person_by_id(s: Session, person_id: int) -> Person | None:
    return s.get(Person, person_id)


def conflicts_by_status(s: Session, status: str, limit: int) -> list[PersonReconciliationConflict]:
    return list(
        s.execute(
            select(PersonReconciliationConflict)
            .where(PersonReconciliationConflict.status == status)
            .order_by(PersonReconciliationConflict.last_seen_at.desc(), PersonReconciliationConflict.id.desc())
            .limit(limit)
        ).scalars()
    )


def conflict_by_id(s: Session, conflict_id: int) -> PersonReconciliationConflict | None:
    return s.get(PersonReconciliationConflict, conflict_id)


def canonical_tool(s: Session, tool_name: str) -> CanonicalToolCache | None:
    return s.get(CanonicalToolCache, tool_name)


def owner_edit_tools(s: Session, rows: list[CatalogCuration]) -> dict[str, CanonicalToolCache]:
    names = {row.tool_name for row in rows if row.edit_kind == CURATION_KIND_WIKI_USERSCRIPT_OWNER}
    return requested_keys.load_tools(s, CanonicalToolCache, sorted(names))


def pending_curations(s: Session) -> list[CatalogCuration]:
    return list(
        s.execute(
            select(CatalogCuration)
            .where(CatalogCuration.deleted_at.is_(None), CatalogCuration.review_status == REVIEW_PENDING)
            .order_by(CatalogCuration.modified_at.desc(), CatalogCuration.id.desc())
            .limit(50)
        ).scalars()
    )


def pending_tool_records(s: Session) -> list[ToolRecord]:
    return list(
        s.execute(
            select(ToolRecord)
            .where(
                ToolRecord.deleted_at.is_(None),
                ToolRecord.visibility == VISIBILITY_PUBLIC,
                ToolRecord.review_status == REVIEW_PENDING,
            )
            .order_by(ToolRecord.modified_at.desc(), ToolRecord.id.desc())
            .limit(50)
        ).scalars()
    )


def pending_health_targets(s: Session) -> list[ToolHealthTarget]:
    return list(
        s.execute(
            select(ToolHealthTarget)
            .where(ToolHealthTarget.deleted_at.is_(None), ToolHealthTarget.review_status == REVIEW_PENDING)
            .order_by(ToolHealthTarget.created_at.desc(), ToolHealthTarget.id.desc())
            .limit(50)
        ).scalars()
    )


def pending_media(s: Session) -> list[ToolMedia]:
    return list(
        s.execute(
            select(ToolMedia)
            .where(ToolMedia.deleted_at.is_(None), ToolMedia.review_status == REVIEW_PENDING)
            .order_by(ToolMedia.created_at.desc(), ToolMedia.id.desc())
            .limit(50)
        ).scalars()
    )


def pending_thanks(s: Session) -> list[ToolThanks]:
    return list(
        s.execute(
            select(ToolThanks)
            .where(ToolThanks.review_status == REVIEW_PENDING)
            .order_by(ToolThanks.created_at.desc(), ToolThanks.id.desc())
            .limit(50)
        ).scalars()
    )

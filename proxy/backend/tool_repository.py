# SPDX-License-Identifier: GPL-3.0-or-later
"""Tool signals, relationships, and health queries within a caller's transaction."""

from dataclasses import dataclass

from sqlalchemy import case, func, literal, select
from sqlalchemy.orm import Session, load_only
from sqlalchemy.sql import Select

from backend.login_repository import lock_user
from backend.models import (
    SourceAnalysisReport,
    ToolEvent,
    ToolHealthTarget,
    ToolMedia,
    ToolPersonRelationship,
    ToolThanks,
    utcnow,
)
from backend.report_selection import approved_reports
from backend.sync import REVIEW_APPROVED, REVIEW_PENDING, SOURCE_LOCAL, SYNC_EVOLVED_REAL, clean_review_status


def latest_public_health_core_statement(tool_name: str) -> Select[SourceAnalysisReport]:
    return (
        approved_reports()
        .options(
            load_only(
                SourceAnalysisReport.report,
                SourceAnalysisReport.created_at,
                SourceAnalysisReport.reviewed_at,
                SourceAnalysisReport.sync_status,
                raiseload=True,
            )
        )
        .where(SourceAnalysisReport.tool_name == tool_name)
        .limit(1)
    )


def relationships_for_person(s: Session, tool_name: str, person_id: int) -> list[ToolPersonRelationship]:
    return list(
        s.execute(
            select(ToolPersonRelationship)
            .where(ToolPersonRelationship.tool_name == tool_name, ToolPersonRelationship.person_id == person_id)
            .order_by(ToolPersonRelationship.relationship_type)
        ).scalars()
    )


def signal_counts(s: Session, clean_name: str, uid: int | None, since: str) -> tuple[int, bool, int]:
    """Read approved thanks, viewer participation and recent event count together."""
    viewer = func.count(case((ToolThanks.user_id == uid, 1))) if uid is not None else literal(0)
    events = (
        select(func.count())
        .select_from(ToolEvent)
        .where(ToolEvent.tool_name == clean_name, ToolEvent.day >= since)
        .scalar_subquery()
    )
    counts = s.execute(
        select(func.count(), viewer, events)
        .select_from(ToolThanks)
        .where(
            ToolThanks.tool_name == clean_name, ToolThanks.active.is_(True), ToolThanks.review_status == REVIEW_APPROVED
        )
    ).one()
    return counts[0], bool(counts[1]), counts[2]


def latest_public_health_target(s: Session, clean_name: str) -> ToolHealthTarget | None:
    return s.execute(
        select(ToolHealthTarget)
        .options(
            load_only(
                ToolHealthTarget.last_status,
                ToolHealthTarget.last_checked_at,
                ToolHealthTarget.target_url,
                ToolHealthTarget.last_error,
                ToolHealthTarget.review_status,
                raiseload=True,
            )
        )
        .where(ToolHealthTarget.tool_name == clean_name, ToolHealthTarget.enabled.is_(True))
        .where(ToolHealthTarget.deleted_at.is_(None))
        .where(ToolHealthTarget.review_status == REVIEW_APPROVED)
        .order_by(ToolHealthTarget.last_checked_at.desc(), ToolHealthTarget.id.desc())
        .limit(1)
    ).scalar_one_or_none()


def add_event(s: Session, clean_name: str, event_type: str, uid: int, meta: dict | None) -> None:
    now = utcnow()
    s.add(
        ToolEvent(
            tool_name=clean_name,
            event_type=event_type,
            user_id=uid,
            created_by_user_id=uid,
            day=now.date().isoformat(),
            event_meta=meta,
            created_at=now,
        )
    )


def viewer_thanks(s: Session, clean_name: str, uid: int) -> ToolThanks | None:
    return s.execute(
        select(ToolThanks)
        .where(ToolThanks.tool_name == clean_name, ToolThanks.user_id == uid)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()


def set_thanks(s: Session, clean_name: str, uid: int, *, active: bool) -> None:
    lock_user(s, uid)
    row = viewer_thanks(s, clean_name, uid)
    if row is None:
        row = ToolThanks(
            tool_name=clean_name,
            user_id=uid,
            created_by_user_id=uid,
            active=active,
            review_status=REVIEW_APPROVED,
        )
        s.add(row)
    else:
        if row.created_by_user_id is None:
            row.created_by_user_id = uid
        row.review_status = clean_review_status(row.review_status, REVIEW_APPROVED)
        row.active = active
        row.updated_at = utcnow()


def creator_health_target(s: Session, clean_name: str, uid: int) -> ToolHealthTarget | None:
    return s.execute(
        select(ToolHealthTarget)
        .where(ToolHealthTarget.tool_name == clean_name, ToolHealthTarget.created_by_user_id == uid)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()


def set_health_target(s: Session, clean_name: str, uid: int, target_url: str) -> ToolHealthTarget:
    lock_user(s, uid)
    row = creator_health_target(s, clean_name, uid)
    if row is None:
        row = ToolHealthTarget(
            tool_name=clean_name,
            created_by_user_id=uid,
            target_url=target_url,
            source=SOURCE_LOCAL,
            sync_status=SYNC_EVOLVED_REAL,
            review_status=REVIEW_PENDING,
        )
        s.add(row)
    else:
        if row.target_url != target_url:
            row.review_status = REVIEW_PENDING
        row.target_url = target_url
        row.source = SOURCE_LOCAL
        row.sync_status = SYNC_EVOLVED_REAL
        row.enabled = True
        row.deleted_at = None
        row.last_error = None
    s.flush()
    return row


def public_media(s: Session, clean_name: str) -> list[ToolMedia]:
    return list(
        s.execute(
            select(ToolMedia)
            .options(
                load_only(
                    ToolMedia.tool_name,
                    ToolMedia.url,
                    ToolMedia.title,
                    ToolMedia.license,
                    ToolMedia.source,
                    ToolMedia.review_status,
                    ToolMedia.created_at,
                    ToolMedia.sync_status,
                    raiseload=True,
                )
            )
            .where(
                ToolMedia.tool_name == clean_name,
                ToolMedia.deleted_at.is_(None),
                ToolMedia.review_status == REVIEW_APPROVED,
            )
            .order_by(ToolMedia.created_at.desc(), ToolMedia.id.desc())
            .limit(12)
        ).scalars()
    )


@dataclass(frozen=True)
class MediaSubmission:
    """Bounded media fields supplied for moderation."""

    url: str
    title: str
    license_id: str
    source: str


def add_media(s: Session, clean_name: str, uid: int, media: MediaSubmission) -> ToolMedia:
    row = ToolMedia(
        tool_name=clean_name,
        user_id=uid,
        created_by_user_id=uid,
        url=media.url,
        title=media.title,
        license=media.license_id,
        source=media.source,
        review_status=REVIEW_PENDING,
        sync_status=SYNC_EVOLVED_REAL,
    )
    s.add(row)
    s.flush()
    return row


def latest_public_health_report(s: Session, tool_name: str) -> SourceAnalysisReport | None:
    return s.execute(latest_public_health_core_statement(tool_name)).scalars().first()


def related_person_ids(s: Session, tool_name: str) -> set[int]:
    return {
        row[0]
        for row in s.execute(
            select(ToolPersonRelationship.person_id).where(ToolPersonRelationship.tool_name == tool_name).distinct()
        ).all()
    }

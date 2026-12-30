# SPDX-License-Identifier: GPL-3.0-or-later
"""Personal overlay and associated activity feed persistence."""

from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from backend.models import ActivityRow, CrawlerUrl, Favorite, ToolList, ToolOverlay, ToolRecord
from backend.overlay_repository import live_overlays
from backend.sync import SOURCE_LOCAL, SYNC_EVOLVED_REAL, SYNC_OFFICIAL, VISIBILITY_PUBLIC, clean_error


@dataclass(frozen=True)
class Activity:
    """Shared provenance for the two feed representations."""

    user_id: int
    client_id: str
    now: datetime
    object_type: str
    object_key: str
    action: str
    official_status: str
    payload: dict


def add_activity(s: Session, activity: Activity, rows: dict[str, dict]) -> None:
    for kind, row in rows.items():
        s.add(
            ActivityRow(
                kind=kind,
                client_id=activity.client_id,
                user_id=activity.user_id,
                created_by_user_id=activity.user_id,
                row=row,
                created_at=activity.now,
                object_type=activity.object_type,
                object_key=activity.object_key,
                action=activity.action,
                official_status=activity.official_status,
                payload=activity.payload,
                source=SOURCE_LOCAL,
                sync_status=SYNC_EVOLVED_REAL,
                last_synced_at=activity.now if activity.official_status == SYNC_OFFICIAL else None,
                last_error=clean_error(activity.payload.get("lastError")),
            ),
        )


def ordered_favorites(s: Session, uid: int) -> list[Favorite]:
    return list(s.execute(select(Favorite).where(Favorite.user_id == uid).order_by(Favorite.position)).scalars())


def active_lists(s: Session, uid: int) -> list[ToolList]:
    return list(
        s.execute(
            select(ToolList)
            .where(ToolList.user_id == uid, ToolList.deleted_at.is_(None))
            .order_by(ToolList.created_at.desc())
        ).scalars()
    )


def enabled_crawler_urls(s: Session, uid: int) -> list[CrawlerUrl]:
    return list(
        s.execute(
            select(CrawlerUrl)
            .where(CrawlerUrl.user_id == uid, CrawlerUrl.enabled.is_(True))
            .order_by(CrawlerUrl.added_at.desc())
        ).scalars()
    )


def visible_or_owned_records(s: Session, uid: int) -> list[ToolRecord]:
    return list(
        s.execute(
            select(ToolRecord)
            .where(
                ToolRecord.deleted_at.is_(None),
                or_(ToolRecord.user_id == uid, ToolRecord.visibility == VISIBILITY_PUBLIC),
            )
            .order_by(ToolRecord.modified_at)
        ).scalars()
    )


def overlays_for_kind(s: Session, kind: str) -> list[ToolOverlay]:
    return list(s.execute(live_overlays(kind).order_by(ToolOverlay.modified_at, ToolOverlay.id)).scalars())


def recent_activity(s: Session, key: str, limit: int) -> list[ActivityRow]:
    return list(
        s.execute(
            select(ActivityRow)
            .where(ActivityRow.kind == key)
            .order_by(ActivityRow.created_at.desc(), ActivityRow.id.desc())
            .limit(limit)
        ).scalars()
    )

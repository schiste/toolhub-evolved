# SPDX-License-Identifier: GPL-3.0-or-later
"""Owner-scoped overlay replacements and global feed retention."""

from __future__ import annotations

from typing import TYPE_CHECKING

from sqlalchemy import Select, delete, func, select

from backend import write_policy
from backend.models import ActivityRow, CrawlerUrl, Favorite, ToolList, ToolOverlay, ToolRecord, utcnow
from backend.mutation_lease import MutationConflictError
from backend.sync import SOURCE_LOCAL, SYNC_LOCAL_DRAFT

if TYPE_CHECKING:
    from collections.abc import Callable
    from datetime import datetime

    from sqlalchemy.orm import Session


def replace_favorites(s: Session, uid: int, names: list[str]) -> None:
    s.execute(delete(Favorite).where(Favorite.user_id == uid))
    s.add_all(
        [
            Favorite(
                user_id=uid,
                created_by_user_id=uid,
                tool_name=n,
                position=i,
                source=SOURCE_LOCAL,
                sync_status=SYNC_LOCAL_DRAFT,
            )
            for i, n in enumerate(names)
        ]
    )


def replace_lists(s: Session, uid: int, rows: list[dict[str, object]]) -> None:
    ids = [str(row["client_id"]) for row in rows]
    if (
        len(set(ids)) != len(ids)
        or s.scalar(
            select(ToolList.user_id)
            .where(ToolList.client_id.in_(ids), ToolList.user_id != uid)
            .limit(1)
            .with_for_update()
        )
        is not None
    ):
        raise MutationConflictError
    s.execute(delete(ToolList).where(ToolList.user_id == uid))
    s.add_all([ToolList(user_id=uid, created_by_user_id=uid, **row) for row in rows])


def replace_crawler_urls(s: Session, uid: int, rows: list[dict[str, object]]) -> None:
    s.execute(delete(CrawlerUrl).where(CrawlerUrl.user_id == uid))
    s.add_all([CrawlerUrl(user_id=uid, created_by_user_id=uid, **row) for row in rows])


def registrations(s: Session, uid: int) -> tuple[set[str], dict[str, ToolRecord]]:
    """Separate reserved names from records owned by this account."""
    others = {r.tool_name for r in s.execute(select(ToolRecord).where(ToolRecord.user_id != uid)).scalars()}
    existing_own = {r.tool_name: r for r in s.execute(select(ToolRecord).where(ToolRecord.user_id == uid)).scalars()}
    return others, existing_own


def replace_registrations(
    s: Session, uid: int, cleaned: dict[str, tuple[dict[str, object], dict[str, object]]]
) -> None:
    s.execute(delete(ToolRecord).where(ToolRecord.user_id == uid))
    s.add_all(
        [
            ToolRecord(tool_name=n, user_id=uid, created_by_user_id=uid, record=rec, modified_at=utcnow(), **meta)
            for n, (rec, meta) in cleaned.items()
        ]
    )


def live_overlays(kind: str) -> Select[ToolOverlay]:
    """Exclude tombstones before merging, comparing or inheriting review state."""
    return select(ToolOverlay).where(ToolOverlay.kind == kind, ToolOverlay.deleted_at.is_(None))


def other_patches(s: Session, uid: int, kind: str) -> dict[str, dict[str, object]]:
    return {
        r.tool_name: write_policy.data_patch(r.patch) if isinstance(r.patch, dict) else {}
        for r in s.execute(
            live_overlays(kind).where(ToolOverlay.user_id != uid).order_by(ToolOverlay.modified_at, ToolOverlay.id)
        ).scalars()
    }


def owned_overlays(s: Session, uid: int, kind: str) -> dict[str, ToolOverlay]:
    return {r.tool_name: r for r in s.execute(live_overlays(kind).where(ToolOverlay.user_id == uid)).scalars()}


def replace_overlays(
    s: Session, uid: int, kind: str, entries: dict[str, tuple[dict[str, object], dict[str, object]]]
) -> None:
    s.execute(delete(ToolOverlay).where(ToolOverlay.user_id == uid, ToolOverlay.kind == kind))
    s.add_all(
        [
            ToolOverlay(
                kind=kind,
                tool_name=name,
                user_id=uid,
                created_by_user_id=uid,
                patch=patch,
                modified_at=utcnow(),
                **meta,
            )
            for name, (patch, meta) in entries.items()
        ]
    )


def append_activity(
    s: Session,
    uid: int,
    key: str,
    rows: list[dict[str, object]],
    *,
    parse_time: Callable[[object], datetime],
) -> None:
    # Dedupe globally, not per user: pulled feeds are global, so clients
    # push other users' rows back — those must not be duplicated under the
    # caller's account.
    known = set(s.execute(select(ActivityRow.client_id).where(ActivityRow.kind == key)).scalars())
    for row in rows:
        client_id = str(row["id"])
        if client_id not in known:
            known.add(client_id)  # a payload may repeat an id — insert once
            s.add(
                ActivityRow(
                    kind=key,
                    client_id=client_id[:64],
                    user_id=uid,
                    created_by_user_id=uid,
                    row=row,
                    created_at=parse_time(row.get("timestamp")),
                )
            )


def trim_activity(s: Session, key: str, keep: int) -> None:
    total = s.execute(select(func.count()).select_from(ActivityRow).where(ActivityRow.kind == key)).scalar_one()
    if total > keep:
        # Fetch victim ids first: MariaDB rejects LIMIT inside IN-subqueries.
        oldest_ids = list(
            s.execute(
                select(ActivityRow.id)
                .where(ActivityRow.kind == key)
                .order_by(ActivityRow.created_at, ActivityRow.id)
                .limit(total - keep)
            ).scalars()
        )
        s.execute(delete(ActivityRow).where(ActivityRow.id.in_(oldest_ids)))

# SPDX-License-Identifier: GPL-3.0-or-later
"""Remove actor-owned local write records within the caller transaction."""

from __future__ import annotations

from typing import TYPE_CHECKING

from sqlalchemy import delete, true
from sqlalchemy.engine import CursorResult

from backend.models import CrawlerUrl, Favorite, ToolOverlay, ToolRecord, User
from backend.sync import SYNC_OFFICIAL

if TYPE_CHECKING:
    from sqlalchemy import Result
    from sqlalchemy.orm import Session


def remove_tool(s: Session, user: User, name: str, *, fallback_only: bool = False) -> Result[tuple[()]]:
    return s.execute(
        delete(ToolRecord).where(
            ToolRecord.sync_status != SYNC_OFFICIAL if fallback_only else true(),
            ToolRecord.tool_name == name,
            ToolRecord.user_id == user.id,
        )
    )


def remove_overlay(s: Session, user: User, name: str, kind: str, *, fallback_only: bool = False) -> Result[tuple[()]]:
    return s.execute(
        delete(ToolOverlay).where(
            ToolOverlay.sync_status != SYNC_OFFICIAL if fallback_only else true(),
            ToolOverlay.tool_name == name,
            ToolOverlay.user_id == user.id,
            ToolOverlay.kind == kind,
        )
    )


def remove_all_overlays(s: Session, user: User, name: str) -> None:
    s.execute(delete(ToolOverlay).where(ToolOverlay.tool_name == name, ToolOverlay.user_id == user.id))


def remove_url(s: Session, user: User, local_id: int) -> Result[tuple[()]]:
    return s.execute(
        delete(CrawlerUrl).where(
            CrawlerUrl.sync_status != SYNC_OFFICIAL, CrawlerUrl.id == local_id, CrawlerUrl.user_id == user.id
        )
    )


def remove_favorite(s: Session, user: User, name: str, *, fallback_only: bool = False) -> Result[tuple[()]]:
    return s.execute(
        delete(Favorite).where(
            Favorite.sync_status != SYNC_OFFICIAL if fallback_only else true(),
            Favorite.user_id == user.id,
            Favorite.tool_name == name,
        )
    )


def deleted_rows(result: object) -> int:
    """Require the driver result that reports an affected row count."""
    if not isinstance(result, CursorResult):
        msg = "missing DELETE row count"
        raise TypeError(msg)
    return result.rowcount

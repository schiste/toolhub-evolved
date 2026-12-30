# SPDX-License-Identifier: GPL-3.0-or-later
"""Remove actor-owned local write records within the caller transaction."""

from __future__ import annotations

from typing import TYPE_CHECKING

from sqlalchemy import delete
from sqlalchemy.engine import CursorResult

from backend.models import CrawlerUrl, Favorite, ToolOverlay, ToolRecord, User

if TYPE_CHECKING:
    from sqlalchemy import Result
    from sqlalchemy.orm import Session


def remove_tool(s: Session, user: User, name: str) -> Result[tuple[()]]:
    return s.execute(delete(ToolRecord).where(ToolRecord.tool_name == name, ToolRecord.user_id == user.id))


def remove_overlay(s: Session, user: User, name: str, kind: str) -> Result[tuple[()]]:
    return s.execute(
        delete(ToolOverlay).where(
            ToolOverlay.tool_name == name, ToolOverlay.user_id == user.id, ToolOverlay.kind == kind
        )
    )


def remove_all_overlays(s: Session, user: User, name: str) -> None:
    s.execute(delete(ToolOverlay).where(ToolOverlay.tool_name == name, ToolOverlay.user_id == user.id))


def remove_url(s: Session, user: User, local_id: int) -> Result[tuple[()]]:
    return s.execute(delete(CrawlerUrl).where(CrawlerUrl.id == local_id, CrawlerUrl.user_id == user.id))


def remove_favorite(s: Session, user: User, name: str) -> Result[tuple[()]]:
    return s.execute(delete(Favorite).where(Favorite.user_id == user.id, Favorite.tool_name == name))


def deleted_rows(result: object) -> int:
    """Require the driver result that reports an affected row count."""
    if not isinstance(result, CursorResult):
        msg = "missing DELETE row count"
        raise TypeError(msg)
    return result.rowcount

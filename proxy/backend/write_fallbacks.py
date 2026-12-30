# SPDX-License-Identifier: GPL-3.0-or-later
"""Look up actor-owned local data for official writes and retries."""

from __future__ import annotations

from typing import TYPE_CHECKING

from sqlalchemy import or_, select

from backend.models import CrawlerUrl, Favorite, ToolList, ToolOverlay, ToolRecord, User
from backend.sync import SYNC_OFFICIAL

if TYPE_CHECKING:
    from sqlalchemy import ScalarResult
    from sqlalchemy.orm import Session


def owner(s: Session, user: User) -> User:
    return s.get(User, user.id) or user


def has_active_tool(s: Session, user: User, name: str) -> bool:
    return (
        s.execute(
            select(ToolRecord.id).where(
                ToolRecord.tool_name == name,
                ToolRecord.user_id == user.id,
                ToolRecord.deleted_at.is_(None),
            )
        ).first()
        is not None
    )


def lists_for_deletion(s: Session, user: User, list_id: str, official_id: int) -> ScalarResult[ToolList]:
    return s.execute(
        select(ToolList).where(
            ToolList.user_id == user.id,
            or_(ToolList.client_id == str(list_id), ToolList.official_list_id == official_id),
        )
    ).scalars()


def urls_for_deletion(s: Session, user: User, url_id: int) -> ScalarResult[CrawlerUrl]:
    return s.execute(
        select(CrawlerUrl).where(
            CrawlerUrl.user_id == user.id,
            CrawlerUrl.official_crawler_url_id == url_id,
        )
    ).scalars()


def active_tool(s: Session, user: User, clean_name: str) -> ToolRecord | None:
    return s.execute(
        select(ToolRecord).where(
            ToolRecord.sync_status != SYNC_OFFICIAL,
            ToolRecord.tool_name == clean_name,
            ToolRecord.user_id == user.id,
            ToolRecord.deleted_at.is_(None),
        )
    ).scalar_one_or_none()


def active_overlay(s: Session, user: User, clean_name: str, overlay_kind: str) -> ToolOverlay | None:
    return s.execute(
        select(ToolOverlay).where(
            ToolOverlay.sync_status != SYNC_OFFICIAL,
            ToolOverlay.kind == overlay_kind,
            ToolOverlay.tool_name == clean_name,
            ToolOverlay.user_id == user.id,
            ToolOverlay.deleted_at.is_(None),
        )
    ).scalar_one_or_none()


def active_list(s: Session, user: User, client_id: str) -> ToolList | None:
    return s.execute(
        select(ToolList).where(
            ToolList.sync_status != SYNC_OFFICIAL,
            ToolList.client_id == client_id,
            ToolList.user_id == user.id,
            ToolList.deleted_at.is_(None),
        )
    ).scalar_one_or_none()


def enabled_url(s: Session, user: User, local_id: int) -> CrawlerUrl | None:
    return s.execute(
        select(CrawlerUrl).where(
            CrawlerUrl.sync_status != SYNC_OFFICIAL,
            CrawlerUrl.id == local_id,
            CrawlerUrl.user_id == user.id,
            CrawlerUrl.enabled.is_(True),
        )
    ).scalar_one_or_none()


def favorite(s: Session, user: User, name: str) -> Favorite | None:
    return s.execute(
        select(Favorite).where(
            Favorite.sync_status != SYNC_OFFICIAL, Favorite.user_id == user.id, Favorite.tool_name == name
        )
    ).scalar_one_or_none()

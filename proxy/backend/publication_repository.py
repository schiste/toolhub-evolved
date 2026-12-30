# SPDX-License-Identifier: GPL-3.0-or-later
"""Persistence for local publications, issue receipts and media."""

from __future__ import annotations

from typing import TYPE_CHECKING

from sqlalchemy import select

from backend.models import IssueReport, ToolMedia, ToolRecord, User

if TYPE_CHECKING:
    from collections.abc import Iterable

    from sqlalchemy.orm import Session

    from backend.github_issues import PublishedIssue


def issue(s: Session, client_id: str) -> IssueReport | None:
    return s.get(IssueReport, client_id)


def reporter(s: Session, uid: int) -> User | None:
    return s.get(User, uid)


def record_issue(s: Session, client_id: str, uid: int, title: str, published: PublishedIssue) -> None:
    s.add(
        IssueReport(
            client_id=client_id,
            user_id=uid,
            title=title,
            repository=published["repository"],
            issue_number=published["number"],
            issue_url=published["url"],
        )
    )


def media(s: Session, media_id: int) -> ToolMedia | None:
    return s.get(ToolMedia, media_id)


def active_records(s: Session) -> Iterable[ToolRecord]:
    return s.execute(
        select(ToolRecord).where(ToolRecord.deleted_at.is_(None)).order_by(ToolRecord.modified_at)
    ).scalars()

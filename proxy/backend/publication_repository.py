# SPDX-License-Identifier: GPL-3.0-or-later
"""Persistence for local publications, issue receipts and media."""

from __future__ import annotations

from typing import TYPE_CHECKING

from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError

from backend import db
from backend.models import IssueReport, ToolMedia, ToolRecord, User
from backend.mutation_lease import duplicate_key

if TYPE_CHECKING:
    from collections.abc import Iterable

    from sqlalchemy.orm import Session

    from backend.github_issues import PublishedIssue


def reporter(s: Session, uid: int) -> User | None:
    return s.get(User, uid)


def reserve_issue(client_id: str, uid: int, title: str) -> bool:
    """Only the transaction that creates the receipt may send the report."""
    try:
        with db.session_scope() as s:
            s.add(
                IssueReport(client_id=client_id, user_id=uid, title=title, repository="", issue_number=0, issue_url="")
            )
    except IntegrityError as exc:
        # The receipt primary key is its only unique index. Do not mask FK or other errors.
        if duplicate_key(exc):
            return False
        raise
    return True


def issue(s: Session, client_id: str) -> IssueReport | None:
    return s.get(IssueReport, client_id)


def release_issue(client_id: str, uid: int) -> None:
    """Only a definite rejection permits a new publishing attempt."""
    with db.session_scope() as s:
        s.execute(
            delete(IssueReport).where(
                IssueReport.client_id == client_id, IssueReport.user_id == uid, IssueReport.issue_number == 0
            )
        )


def record_issue(client_id: str, uid: int, published: PublishedIssue) -> bool:
    """Complete only the caller's outstanding reservation."""
    with db.session_scope() as s:
        row = s.get(IssueReport, client_id, with_for_update=True)
        if row is None or row.user_id != uid or row.issue_number != 0:
            return False
        row.issue_number = published["number"]
        row.issue_url = published["url"]
        row.repository = published["repository"]
    return True


def media(s: Session, media_id: int) -> ToolMedia | None:
    return s.get(ToolMedia, media_id)


def active_records(s: Session) -> Iterable[ToolRecord]:
    return s.execute(
        select(ToolRecord).where(ToolRecord.deleted_at.is_(None)).order_by(ToolRecord.modified_at)
    ).scalars()

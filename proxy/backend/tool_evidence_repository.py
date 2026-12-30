# SPDX-License-Identifier: GPL-3.0-or-later
"""Read tool ownership evidence and persist source analysis reports."""

from __future__ import annotations

from typing import TYPE_CHECKING

from sqlalchemy import select

from backend.models import SourceAnalysisReport, ToolAuthorKey, ToolinfoControlChallenge, ToolPersonRelationship
from backend.sync import REVIEW_OPEN, SOURCE_LOCAL, SYNC_EVOLVED_REAL

if TYPE_CHECKING:
    from sqlalchemy import ColumnElement
    from sqlalchemy.orm import Session


def related_people(s: Session, tool_name: str) -> set[int]:
    return {
        row[0]
        for row in s.execute(
            select(ToolPersonRelationship.person_id).where(ToolPersonRelationship.tool_name == tool_name).distinct()
        ).all()
    }


def reports(s: Session, uid: int, tool_name: str | None, limit: int) -> list[SourceAnalysisReport]:
    stmt = select(SourceAnalysisReport).where(SourceAnalysisReport.user_id == uid)
    if tool_name is not None:
        stmt = stmt.where(SourceAnalysisReport.tool_name == tool_name)
    return list(
        s.execute(stmt.order_by(SourceAnalysisReport.created_at.desc(), SourceAnalysisReport.id.desc()).limit(limit))
        .scalars()
        .all()
    )


def create_report(
    s: Session, uid: int, tool_name: str | None, source_label: str, report: dict[str, object]
) -> SourceAnalysisReport:
    row = SourceAnalysisReport(
        user_id=uid,
        created_by_user_id=uid,
        tool_name=tool_name,
        source_label=source_label,
        report=report,
        review_status=REVIEW_OPEN,
        source=SOURCE_LOCAL,
        sync_status=SYNC_EVOLVED_REAL,
    )
    s.add(row)
    return row


def get_report(s: Session, report_id: int) -> SourceAnalysisReport | None:
    return s.get(SourceAnalysisReport, report_id)


def recent_challenges(s: Session, uid: int) -> list[ToolinfoControlChallenge]:
    return list(
        s.execute(
            select(ToolinfoControlChallenge)
            .where(ToolinfoControlChallenge.user_id == uid)
            .order_by(ToolinfoControlChallenge.created_at.desc(), ToolinfoControlChallenge.id.desc())
            .limit(50)
        ).scalars()
    )


def owned_challenge(s: Session, uid: int, challenge_id: int) -> ToolinfoControlChallenge | None:
    return s.execute(
        select(ToolinfoControlChallenge).where(
            ToolinfoControlChallenge.id == challenge_id,
            ToolinfoControlChallenge.user_id == uid,
        )
    ).scalar_one_or_none()


def active_key(s: Session, owner: ColumnElement[bool], key_id: str) -> ToolAuthorKey | None:
    return s.execute(
        select(ToolAuthorKey).where(
            owner,
            ToolAuthorKey.key_id == key_id,
            ToolAuthorKey.revoked_at.is_(None),
        )
    ).scalar_one_or_none()

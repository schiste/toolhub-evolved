# SPDX-License-Identifier: GPL-3.0-or-later
"""Approved source evidence shared by graph, catalog and public health readers."""

from __future__ import annotations

from typing import TYPE_CHECKING

from sqlalchemy import func, select

from backend.models import SourceAnalysisReport
from backend.sync import REVIEW_APPROVED

if TYPE_CHECKING:
    from datetime import datetime

    from sqlalchemy.orm import Session
    from sqlalchemy.sql import ColumnElement, Select


def _approved() -> ColumnElement[bool]:
    return SourceAnalysisReport.review_status == REVIEW_APPROVED


def approved_reports() -> Select[SourceAnalysisReport]:
    """Prefer a dated approval, then creation time and ID. MariaDB lacks NULLS LAST."""
    return (
        select(SourceAnalysisReport)
        .where(_approved())
        .order_by(
            SourceAnalysisReport.tool_name,
            SourceAnalysisReport.reviewed_at.is_(None),
            SourceAnalysisReport.reviewed_at.desc(),
            SourceAnalysisReport.created_at.desc(),
            SourceAnalysisReport.id.desc(),
        )
    )


def latest_reports(s: Session, names: list[str]) -> dict[str, SourceAnalysisReport]:
    """Select the winning approved row per nonempty tool name."""
    statement = approved_reports().where(SourceAnalysisReport.tool_name.in_(names))
    out: dict[str, SourceAnalysisReport] = {}
    for row in s.execute(statement).scalars():
        if row.tool_name:
            out.setdefault(row.tool_name, row)
    return out


def latest_report_times(s: Session) -> dict[str, datetime]:
    """Use creation time only when all approved reports for a tool lack a review date."""
    latest = func.coalesce(func.max(SourceAnalysisReport.reviewed_at), func.max(SourceAnalysisReport.created_at))
    statement = (
        select(SourceAnalysisReport.tool_name, latest).where(_approved()).group_by(SourceAnalysisReport.tool_name)
    )
    return {name: timestamp for name, timestamp in s.execute(statement) if name}

# SPDX-License-Identifier: GPL-3.0-or-later
"""Queue reconciliation work without importing the reconciliation worker."""

from __future__ import annotations

from typing import TYPE_CHECKING

from sqlalchemy.dialects.mysql import insert as mysql_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from backend import db
from backend.models import PersonReconciliationQueue, utcnow

if TYPE_CHECKING:
    from sqlalchemy.orm import Session


def clean_value(value: object, limit: int = 255) -> str:
    return str(value or "").strip()[:limit]


def enqueue_tool_names_in_session(s: Session, tool_names: list[str], *, reason: str = "data_ingestion") -> int:
    """Upsert reconciliation work within the caller's transaction."""
    names = sorted({clean_value(name) for name in tool_names if clean_value(name)})
    if not names:
        return 0
    now = utcnow()
    clean_reason = clean_value(reason, 64) or "data_ingestion"
    rows = [{"tool_name": name, "reason": clean_reason, "enqueued_at": now} for name in names]
    dialect = s.get_bind().dialect.name
    if dialect in {"mysql", "mariadb"}:
        statement = mysql_insert(PersonReconciliationQueue).values(rows)
        s.execute(
            statement.on_duplicate_key_update(
                reason=statement.inserted.reason,
                enqueued_at=statement.inserted.enqueued_at,
                next_attempt_at=None,
                last_error=None,
            )
        )
    elif dialect == "sqlite":
        sqlite_statement = sqlite_insert(PersonReconciliationQueue).values(rows)
        s.execute(
            sqlite_statement.on_conflict_do_update(
                index_elements=[PersonReconciliationQueue.tool_name],
                set_={
                    "reason": sqlite_statement.excluded.reason,
                    "enqueued_at": sqlite_statement.excluded.enqueued_at,
                    "next_attempt_at": None,
                    "last_error": None,
                },
            )
        )
    else:
        for row_values in rows:
            row = s.get(PersonReconciliationQueue, row_values["tool_name"])
            if row is None:
                s.add(PersonReconciliationQueue(**row_values))
            else:
                row.reason = clean_reason
                row.enqueued_at = now
                row.next_attempt_at = None
                row.last_error = None
    return len(names)


def enqueue_tool_names(tool_names: list[str], *, reason: str = "data_ingestion") -> int:
    with db.session_scope() as s:
        return enqueue_tool_names_in_session(s, tool_names, reason=reason)

# SPDX-License-Identifier: GPL-3.0-or-later
"""Match batches of requested strings under a database column's collation."""

from __future__ import annotations

from typing import TYPE_CHECKING, TypeVar

from sqlalchemy import false, literal, select, union_all

from backend.models import CanonicalToolCache, CatalogToolProjection, ToolOwnerCache

if TYPE_CHECKING:
    from collections.abc import Sequence

    from sqlalchemy.orm import InstrumentedAttribute, Session
    from sqlalchemy.sql import CompoundSelect

# Two binds per key and a seed SELECT. Stay below SQLite's historical limits
# of 999 parameters and 500 compound SELECT terms, leaving room for filters.
BATCH_SIZE = 400
_Tool = TypeVar("_Tool", CanonicalToolCache, CatalogToolProjection, ToolOwnerCache)


def requested_keys(column: InstrumentedAttribute[str], keys: Sequence[str]) -> CompoundSelect[str, int]:
    """Return one batch as (name, position), retaining each caller spelling.

    The empty first arm gives the derived column the same collation as the
    stored key. Positions distinguish strings even if MariaDB compares them
    equal. Callers with larger sets should split them into BATCH_SIZE windows.
    """
    return union_all(
        select(column.label("name"), literal(-1).label("position")).where(false()),
        *(select(literal(key), literal(i)) for i, key in enumerate(keys)),
    )


def _load_batch(session: Session, model: type[_Tool], names: Sequence[str]) -> dict[str, _Tool]:
    requested = requested_keys(model.tool_name, names).subquery()
    statement = select(requested.c.position, model).join_from(requested, model, model.tool_name == requested.c.name)
    return {names[row[0]]: row[1] for row in session.execute(statement)}


def load_tools(session: Session, model: type[_Tool], names: Sequence[str]) -> dict[str, _Tool]:
    """Resolve tool primary keys as Session.get would, one read per batch."""
    if len(names) == 1:
        row = session.get(model, names[0])
        return {names[0]: row} if row is not None else {}
    rows: dict[str, _Tool] = {}
    for start in range(0, len(names), BATCH_SIZE):
        rows.update(_load_batch(session, model, names[start : start + BATCH_SIZE]))
    return rows

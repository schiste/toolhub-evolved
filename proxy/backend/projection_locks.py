# SPDX-License-Identifier: GPL-3.0-or-later
"""Coordinate public projections sharing the same refresh and failure policy."""

from collections.abc import Iterator, Sequence
from datetime import datetime
from typing import TypeVar

from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.models import CatalogToolProjection, GraphToolEnrichment

Projection = TypeVar("Projection", CatalogToolProjection, GraphToolEnrichment)


def lock_batch(session: Session, model: type[Projection], names: Sequence[str]) -> dict[str, Projection]:
    """Lock in key order before reading inputs, using one statement per batch."""
    statement = select(model).where(model.tool_name.in_(names)).order_by(model.tool_name).with_for_update()
    return {row.tool_name: row for row in session.scalars(statement)}


def superseded(row: CatalogToolProjection | GraphToolEnrichment | None, started: datetime | None) -> bool:
    """Keep newer successful projections when an older attempt finishes late."""
    return started is not None and row is not None and row.refreshed_at is not None and row.refreshed_at > started


def current_rows(
    locked: dict[str, Projection], names: Sequence[str], started: datetime | None
) -> Iterator[tuple[str, Projection | None]]:
    for name in names:
        row = locked.get(name)
        if not superseded(row, started):
            yield name, row

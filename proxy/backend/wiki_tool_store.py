# SPDX-License-Identifier: GPL-3.0-or-later
"""Persist canonical catalogue records owned by a single wiki source."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import timedelta
from typing import TYPE_CHECKING, TypedDict

from sqlalchemy import select

from backend import api_cache, canonical_tools, catalog_facets, catalog_projection, db
from backend.models import CanonicalToolCache, utcnow
from backend.people_reconcile import enqueue_tool_names_in_session
from backend.requested_keys import load_tools
from backend.sync import SYNC_EVOLVED_REAL

if TYPE_CHECKING:
    from collections.abc import Callable, Mapping
    from datetime import datetime

    from sqlalchemy.orm import Session


class WikiRecord(TypedDict):
    """Common provenance field on both wiki toolinfo records."""

    url: str


@dataclass(frozen=True)
class WikiSource:
    """Ownership scope and expiry policy for one wiki inventory."""

    source: str
    prefix: str
    retirement_reason: str
    fresh_seconds: int
    stale_seconds: int


def _describe(row: CanonicalToolCache, record: WikiRecord, source: WikiSource, now: datetime) -> None:
    # Setting record also derives lifecycle, card_record and search_text.
    row.record = dict(record)
    row.source_url = record["url"][: canonical_tools.MAX_SOURCE_URL]
    row.source = source.source
    row.sync_status = SYNC_EVOLVED_REAL
    row.fetched_at = now
    row.expires_at = now + timedelta(seconds=source.fresh_seconds)
    row.stale_until = now + timedelta(seconds=source.stale_seconds)


def _write(
    session: Session, source: WikiSource, wanted: Mapping[str, WikiRecord], counts: dict[str, int], now: datetime
) -> tuple[list[str], list[str]]:
    written: list[str] = []
    prefix = canonical_tools.escape_like(source.prefix)
    ours = {
        row.tool_name: row
        for row in session.execute(
            select(CanonicalToolCache).where(
                CanonicalToolCache.source == source.source,
                CanonicalToolCache.tool_name.like(f"{prefix}%", escape="\\"),
            )
        ).scalars()
    }
    # Resolve possible collisions before making changes. Keep the source
    # inventory separate so a foreign row can never enter the retirement set.
    missing = [name for name in wanted if name not in ours]
    matches = load_tools(session, CanonicalToolCache, missing)
    for name, record in wanted.items():
        row = ours.get(name) or matches.get(name)
        if row is not None and row.source != source.source:
            # Something else already owns this name. Whatever it is, it was not
            # synthesized from a wiki, and overwriting a real catalogue record
            # with a guess about a name collision is not a trade worth making.
            counts["conflicted"] += 1
            continue
        if row is None:
            row = CanonicalToolCache(tool_name=name)
            session.add(row)
        elif row.record == record:
            counts["unchanged"] += 1
            continue
        _describe(row, record, source, now)
        written.append(name)
        counts["written"] += 1
    # A stored name may equal a requested one only under the database collation.
    matched_names = {row.tool_name for row in matches.values()}
    retired = sorted(name for name in ours if name not in wanted and name not in matched_names)
    for name in retired:
        # The record is gone from its source inventory, so the only thing
        # that ever asserted this tool exists has stopped saying so.
        session.delete(ours[name])
        counts["retired"] += 1
    return retired, written


def synchronize(
    wiki: str,
    source: WikiSource,
    fields: tuple[str, ...],
    records: Callable[[Session, str, dict[str, int]], Mapping[str, WikiRecord]],
) -> dict[str, str | int]:
    """Rebuild from the stored inventory and notify readers after commit."""
    counts = dict.fromkeys(fields, 0)
    now = utcnow()
    with db.session_scope() as session:
        wanted = records(session, wiki, counts)
        retired, written = _write(session, source, wanted, counts, now)
        if retired:
            enqueue_tool_names_in_session(session, retired, reason=source.retirement_reason)
        if counts["written"] or retired:
            catalog_facets.mark_dirty(session)
    for name in retired:
        api_cache.invalidate_tool(name)
    if written:
        # The projection is what every read surface actually serves, and
        # nothing else will tell it this record moved: `refresh_candidates`
        # notices a version bump, an error, or a newer analysis report, and a
        # census writes none of those. Left unsent, a licence or a title the
        # census stored sits in the canonical row indefinitely -- which is how
        # 41,826 rows came to be newer than the projection reporting on them.
        # Bounded by construction: `_write` skips a row whose record is
        # unchanged, so a steady-state pass sends nothing at all.
        catalog_projection.refresh_tool_names(written)
    return {"wiki": wiki, **counts}

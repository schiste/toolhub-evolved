# SPDX-License-Identifier: GPL-3.0-or-later
"""Catalog discovery counts, dependency expansion and recent crawler history."""

from __future__ import annotations

from typing import TYPE_CHECKING

from sqlalchemy import func, or_, select

from backend import canonical_tools
from backend.models import CanonicalToolCache, CatalogFacetValue, CrawlerRun

if TYPE_CHECKING:
    from sqlalchemy.orm import Session


# Keep OR expression depth and bind counts bounded even on long facet queries.
DEPENDENCY_BATCH_SIZE = 100


def tool_count(s: Session) -> int:
    return int(s.execute(select(func.count(CanonicalToolCache.tool_name))).scalar() or 0)


def recent_crawls(s: Session) -> list[CrawlerRun]:
    return list(
        s.execute(select(CrawlerRun).order_by(CrawlerRun.started_at.desc(), CrawlerRun.id.desc()).limit(20)).scalars()
    )


def _matching_dependencies(s: Session, names: list[str]) -> list[str]:
    # Escape each suffix independently: "%" and "_" are literal package characters.
    suffixes = [CatalogFacetValue.value.like(f"%:{canonical_tools.escape_like(name)}", escape="\\") for name in names]
    statement = (
        select(CatalogFacetValue.value).where(CatalogFacetValue.field == "dependency", or_(*suffixes)).distinct()
    )
    return list(s.scalars(statement))


def dependency_values(s: Session, raw: list[str]) -> list[str]:
    """Expand bare package names to every ecosystem-prefixed stored value.

    Stored dependency values are "{ecosystem}:{name}" (source_analyzer.py);
    requiring callers to know the ecosystem would make the obvious query
    ("pywikibot") silently return nothing.
    """
    terms = dict.fromkeys(str(value or "").strip().casefold() for value in raw)
    expanded = [term for term in terms if ":" in term]
    bare = [term for term in terms if term and ":" not in term]
    for start in range(0, len(bare), DEPENDENCY_BATCH_SIZE):
        expanded.extend(_matching_dependencies(s, bare[start : start + DEPENDENCY_BATCH_SIZE]))
    return expanded

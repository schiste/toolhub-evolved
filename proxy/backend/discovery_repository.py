# SPDX-License-Identifier: GPL-3.0-or-later
"""Catalog discovery counts, dependency expansion and recent crawler history."""

from __future__ import annotations

from typing import TYPE_CHECKING

from sqlalchemy import func, select

from backend import canonical_tools
from backend.models import CanonicalToolCache, CatalogFacetValue, CrawlerRun

if TYPE_CHECKING:
    from sqlalchemy.orm import Session


def tool_count(s: Session) -> int:
    return int(s.execute(select(func.count(CanonicalToolCache.tool_name))).scalar() or 0)


def recent_crawls(s: Session) -> list[CrawlerRun]:
    return list(
        s.execute(select(CrawlerRun).order_by(CrawlerRun.started_at.desc(), CrawlerRun.id.desc()).limit(20)).scalars()
    )


def dependency_values(s: Session, raw: list[str]) -> list[str]:
    """Expand bare package names to every ecosystem-prefixed stored value.

    Stored dependency values are "{ecosystem}:{name}" (source_analyzer.py);
    requiring callers to know the ecosystem would make the obvious query
    ("pywikibot") silently return nothing.
    """
    expanded: list[str] = []
    for value in raw:
        clean = str(value or "").strip().casefold()
        if not clean:
            continue
        if ":" in clean:
            expanded.append(clean)
            continue
        expanded.extend(
            s.execute(
                select(CatalogFacetValue.value)
                .where(
                    CatalogFacetValue.field == "dependency",
                    # Escaped: "%" must not read the whole dependency
                    # vocabulary and "my_lib" must not match "myxlib".
                    CatalogFacetValue.value.like(f"%:{canonical_tools.escape_like(clean)}", escape="\\"),
                )
                .distinct()
            ).scalars()
        )
    return expanded

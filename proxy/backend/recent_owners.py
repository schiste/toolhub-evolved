# SPDX-License-Identifier: GPL-3.0-or-later
"""Shared owner-by-tool cache for the Recent changes page."""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import timedelta
from typing import TypedDict

from sqlalchemy import delete
from sqlalchemy.exc import SQLAlchemyError

from backend import canonical_tools, db, requested_keys
from backend.cache_writes import store
from backend.failure_reporting import report_failure
from backend.models import ToolOwnerCache, utcnow

OWNER_FRESH_SECONDS = 24 * 60 * 60
OWNER_STALE_SECONDS = 7 * 24 * 60 * 60
OWNER_NEGATIVE_FRESH_SECONDS = 60 * 60
# Unresolved names get a short total lifetime. They are the ones an attacker can
# mint without limit, and there is nothing worth keeping in a row that says "no
# owner found", so they must drain quickly rather than sit for the full week.
OWNER_NEGATIVE_STALE_SECONDS = 60 * 60
OWNER_MAX_NAMES = 50
OWNER_ERROR_LIMIT = 2000
# Local catalog lookups one resolve_owners() call may trigger. Cache hits are
# free; only cold names spend budget, bounding database work for anonymous reads.
OWNER_FETCH_BUDGET = 10
SOURCE_DEFERRED = "deferred"


@dataclass(frozen=True)
class OwnerResult:
    """One resolved owner label and its cache metadata."""

    tool_name: str
    owner: str
    source: str
    cached: bool
    stale: bool = False


def clean_tool_names(values: Sequence[object], *, limit: int = OWNER_MAX_NAMES) -> list[str]:
    """Return unique non-empty Toolhub tool names, preserving first-seen order."""
    out: list[str] = []
    seen: set[str] = set()
    for value in values:
        name = str(value or "").strip()
        key = name.casefold()
        if name and key not in seen:
            out.append(name[:255])
            seen.add(key)
        if len(out) >= limit:
            break
    return out


def owner_from_tool_record(raw: object) -> str:
    """Extract the display owner label the Recent table should show."""
    if not isinstance(raw, dict):
        return ""
    author = raw.get("author")
    authors = author if isinstance(author, list) else [author]
    for item in authors:
        if isinstance(item, dict):
            for key in ("name", "developer_username", "wiki_username"):
                value = str(item.get(key) or "").strip()
                if value:
                    return value
        elif isinstance(item, str | int | float):
            value = str(item).strip()
            if value:
                return value
    created_by = raw.get("created_by")
    if isinstance(created_by, dict):
        return str(created_by.get("username") or "").strip()
    return ""


def _row_payload(row: ToolOwnerCache, *, stale: bool = False) -> OwnerResult:
    return OwnerResult(row.tool_name, row.owner or "", row.source or "toolhub_detail", cached=True, stale=stale)


def _cached_owners(names: list[str]) -> dict[str, OwnerResult]:
    if not names:
        return {}
    now = utcnow()
    try:
        with db.session_scope() as s:
            rows = requested_keys.load_tools(s, ToolOwnerCache, names)
            return {
                name: _row_payload(row, stale=row.expires_at <= now)
                for name, row in rows.items()
                if row.expires_at > now or row.stale_until > now
            }
    except SQLAlchemyError:
        report_failure("recent_owners.cached_owner")
        return {}


def _store_owner(tool_name: str, owner: str, *, source: str = "local_catalog", error: str | None = None) -> None:
    now = utcnow()
    fresh_seconds = OWNER_FRESH_SECONDS if owner else OWNER_NEGATIVE_FRESH_SECONDS
    stale_seconds = OWNER_STALE_SECONDS if owner else OWNER_NEGATIVE_STALE_SECONDS
    row = ToolOwnerCache(
        tool_name=tool_name,
        owner=owner[:255],
        source=source,
        fetched_at=now,
        expires_at=now + timedelta(seconds=fresh_seconds),
        stale_until=now + timedelta(seconds=fresh_seconds + stale_seconds),
        last_error=error[:OWNER_ERROR_LIMIT] if error else None,
    )
    try:
        with db.session_scope() as s:
            store(s, row)
    except SQLAlchemyError:
        report_failure("recent_owners.store_owner")
        return


def _mark_failure(tool_name: str, error: str) -> None:
    try:
        with db.session_scope() as s:
            row = s.get(ToolOwnerCache, tool_name, with_for_update=True)
            if row is not None:
                row.last_error = error[:OWNER_ERROR_LIMIT]
    except SQLAlchemyError:
        report_failure("recent_owners.mark_failure")
        return


def _owner_failure(tool_name: str, error: str, cached: OwnerResult | None) -> OwnerResult:
    if cached is not None:
        _mark_failure(tool_name, error)
        return cached
    _store_owner(tool_name, "", error=error)
    return OwnerResult(tool_name, "", "local_catalog_error", cached=False)


def _fetch_owners(names: list[str]) -> dict[str, OwnerResult]:
    if not names:
        return {}
    try:
        records = canonical_tools.tools_by_name(names)
        labels = {
            name: owner_from_tool_record(record)
            for name in names
            if isinstance(record := records.get(name, {}).get("record"), dict)
        }
        error = "tool is absent from the local catalog replica"
    except Exception:  # noqa: BLE001 - owner enrichment must never break Recent.
        report_failure("recent_owners.fetch_owner")
        labels = {}
        error = "local catalog read failed"

    # Another worker may have refreshed a missing owner since our first read.
    fallback = _cached_owners([name for name in names if name not in labels])
    results = {}
    for name in names:
        if name in labels:
            _store_owner(name, labels[name])
            results[name] = OwnerResult(name, labels[name], "local_catalog", cached=True)
        else:
            results[name] = _owner_failure(name, error, fallback.get(name))
    return results


def purge_expired() -> int:
    """Delete owner rows whose stale window has passed.

    Nothing else removes rows from this table: one is written per unique tool
    name ever looked up, including names that resolved to nothing. Without a
    sweep the table only grows, in a ToolsDB instance shared with every other
    Toolforge tool. Called once a minute from the cache-invalidation job.
    """
    now = utcnow()
    try:
        with db.session_scope() as s:
            result = s.connection().execute(delete(ToolOwnerCache).where(ToolOwnerCache.stale_until <= now))
            return int(result.rowcount or 0)
    except SQLAlchemyError:
        report_failure("recent_owners.purge_expired")
        return 0


class _OwnerMetadata(TypedDict):
    source: str
    cached: bool
    stale: bool


class _OwnerResults(TypedDict):
    count: int
    owners: dict[str, str]
    meta: dict[str, _OwnerMetadata]


def resolve_owners(tool_names: Sequence[object], *, fetch_budget: int | None = None) -> _OwnerResults:
    """Resolve owner labels for a bounded set of recent-change tool names.

    `fetch_budget` caps how many names may be resolved from the local catalog in one
    call; None means unlimited. Names beyond the budget come back with an empty
    owner and source SOURCE_DEFERRED, and are deliberately *not* written to the
    owner cache — a deferred name is unknown, not known-empty, so callers must
    be able to ask again.
    """
    names = clean_tool_names(tool_names)
    owners: dict[str, str] = {}
    meta: dict[str, _OwnerMetadata] = {}
    fresh = {name: row for name, row in _cached_owners(names).items() if not row.stale}
    missing = [name for name in names if name not in fresh]
    selected = missing if fetch_budget is None else missing[: max(0, fetch_budget)]
    resolved = fresh | _fetch_owners(selected)
    for name in names:
        result = resolved.get(name) or OwnerResult(name, "", SOURCE_DEFERRED, cached=False)
        owners[name] = result.owner
        meta[name] = {"source": result.source, "cached": result.cached, "stale": result.stale}
    return {"count": len(names), "owners": owners, "meta": meta}

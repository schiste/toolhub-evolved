# SPDX-License-Identifier: GPL-3.0-or-later
"""Paced, resumable backfill of public Toolforge maintainer evidence."""

from __future__ import annotations

import argparse
import time
from typing import TYPE_CHECKING, NamedTuple

import requests
from sqlalchemy import select

from backend import canonical_tools, db, job_config, job_runner, maintainer_index
from backend.author_claims import (
    TOOLFORGE_CLAIM_TTL,
    ToolforgeMaintainerProvider,
    parse_toolsadmin_maintainer_entries,
    toolforge_names_from_toolhub_tool,
)
from backend.models import MaintainerBackfillState, ToolRelationshipEvidence, utcnow

if TYPE_CHECKING:
    from collections.abc import Callable

    from sqlalchemy.orm import Session

    from backend.author_claims import ToolsadminMaintainer


STATE_KEY = "toolforge_toolsadmin"
DEFAULT_LIMIT = 60
MAX_LIMIT = 100
DEFAULT_MIN_INTERVAL_SECONDS = 3.0
MAX_MIN_INTERVAL_SECONDS = 60.0
HTTP_NOT_FOUND = 404
HTTP_BAD_REQUEST = 400


def _state(s: Session) -> MaintainerBackfillState:
    row = s.get(MaintainerBackfillState, STATE_KEY)
    if row is None:
        row = MaintainerBackfillState(key=STATE_KEY)
        s.add(row)
    return row


def _bounded_limit(value: int) -> int:
    return max(1, min(MAX_LIMIT, int(value or DEFAULT_LIMIT)))


def _bounded_interval(value: float) -> float:
    return max(DEFAULT_MIN_INTERVAL_SECONDS, min(MAX_MIN_INTERVAL_SECONDS, float(value)))


def _candidates() -> list[tuple[str, dict[str, object], list[str]]]:
    """Return cached canonical tools that map deterministically to Toolforge accounts."""
    rows: list[tuple[str, dict[str, object], list[str]]] = []
    for item in canonical_tools.records():
        name = str(item.get("toolName") or "").strip()
        record = item.get("record")
        if not name or not isinstance(record, dict):
            continue
        toolforge_names = toolforge_names_from_toolhub_tool(name, record)
        if toolforge_names:
            rows.append((name, record, toolforge_names))
    return sorted(rows, key=lambda item: item[0])


def _batch(
    rows: list[tuple[str, dict[str, object], list[str]]],
    cursor: str | None,
    limit: int,
) -> tuple[list[tuple[str, dict[str, object], list[str]]], bool, int]:
    if not rows:
        return [], True, 0
    names = [row[0] for row in rows]
    start = names.index(cursor) + 1 if cursor in names else 0
    selected = rows[start : start + limit]
    return selected, start + len(selected) >= len(rows), start


def _durably_projected_tools() -> set[str]:
    """Return tools already covered by the complete LDAP generation."""
    with db.session_scope() as s:
        return set(
            s.execute(
                select(ToolRelationshipEvidence.tool_name).where(
                    ToolRelationshipEvidence.source == maintainer_index.SOURCE_TOOLFORGE_LDAP,
                    ToolRelationshipEvidence.withdrawn_at.is_(None),
                )
            ).scalars()
        )


class PageFetch(NamedTuple):
    """What one tool's Toolsadmin lookups produced.

    ``missing`` is counted rather than folded into failure because a tool with
    no account page is a finished answer -- the tool is not on Toolforge -- and
    a run made entirely of those is a complete run, not a broken one.
    """

    pages: list[tuple[str, list[ToolsadminMaintainer], str]]
    success: bool
    requests: int
    missing: int


def _fetch_pages(
    provider: ToolforgeMaintainerProvider,
    toolforge_names: list[str],
    *,
    sleep_fn: Callable[[float], None],
    request_count: int,
) -> PageFetch:
    """Fetch all account pages for one tool; report success, cost and absences."""
    pages: list[tuple[str, list[ToolsadminMaintainer], str]] = []
    missing = 0
    for toolforge_name in toolforge_names:
        if request_count:
            sleep_fn(DEFAULT_MIN_INTERVAL_SECONDS)
        request_count += 1
        evidence_url = provider.evidence_url(toolforge_name)
        try:
            status, body = provider.fetcher(toolforge_name)
        except requests.RequestException:
            return PageFetch(pages, success=False, requests=request_count, missing=missing)
        if status == HTTP_NOT_FOUND:
            missing += 1
            continue
        if status >= HTTP_BAD_REQUEST:
            return PageFetch(pages, success=False, requests=request_count, missing=missing)
        pages.append((toolforge_name, parse_toolsadmin_maintainer_entries(body), evidence_url))
    return PageFetch(pages, success=True, requests=request_count, missing=missing)


def run(
    *,
    limit: int = DEFAULT_LIMIT,
    min_interval_seconds: float = DEFAULT_MIN_INTERVAL_SECONDS,
    sleep_fn: Callable[[float], None] = time.sleep,
    provider: ToolforgeMaintainerProvider | None = None,
) -> dict[str, int | bool | str]:
    """Process one bounded cursor window and checkpoint every tool."""
    effective_limit = _bounded_limit(limit)
    interval = _bounded_interval(min_interval_seconds)
    provider = provider or ToolforgeMaintainerProvider()
    all_rows = _candidates()
    durable_tools = _durably_projected_tools()
    rows = [row for row in all_rows if row[0] not in durable_tools]
    with db.session_scope() as s:
        state = _state(s)
        cursor = state.next_tool_name
        state.status = "running"
        state.last_started_at = utcnow()
        state.last_error = None
    batch, cycle_complete, start = _batch(rows, cursor, effective_limit)
    checked = found = failed = 0
    fetched = missing = listed = 0
    request_count = 0
    for index, (tool_name, _record, toolforge_names) in enumerate(batch):
        pages, success, request_count, absent = _fetch_pages(
            provider,
            toolforge_names,
            sleep_fn=lambda seconds: sleep_fn(max(interval, seconds)),
            request_count=request_count,
        )
        fetched += len(pages)
        missing += absent
        listed += sum(len(maintainers) for _name, maintainers, _url in pages)

        # Loop values are bound as defaults so the closure records the tool it
        # was built for, not whatever the loop reached by the time it runs.
        def record(
            tool_name: str = tool_name,
            index: int = index,
            pages: list[tuple[str, list[ToolsadminMaintainer], str]] = pages,
            *,
            success: bool = success,
        ) -> int:
            with db.session_scope() as s:
                state = _state(s)
                edge_count = 0
                if success:
                    edge_count = len(
                        maintainer_index.replace_toolforge_maintainer_edges(
                            s,
                            tool_name,
                            pages,
                            checked_at=utcnow(),
                            expires_at=utcnow() + TOOLFORGE_CLAIM_TTL,
                        )
                    )
                    state.last_success_at = utcnow()
                state.tools_checked += 1
                state.maintainers_found += edge_count
                state.failed_tools += 0 if success else 1
                state.next_tool_name = None if cycle_complete and index == len(batch) - 1 else tool_name
                state.status = "idle"
                return edge_count

        # Several bounded jobs update the shared identity tables every minute
        # and MariaDB breaks a lock cycle by undoing one of them. Recording one
        # tool's maintainers is idempotent, so losing that race should cost a
        # moment rather than the rest of the sweep.
        found += db.run_with_lock_retry(record)
        checked += 1
        failed += 0 if success else 1
    if not batch:
        with db.session_scope() as s:
            state = _state(s)
            state.next_tool_name = None
            state.status = "idle"
            state.last_success_at = utcnow()
    elif cycle_complete:
        with db.session_scope() as s:
            state = _state(s)
            state.cycles_completed += 1
            state.last_completed_at = utcnow()
            state.next_tool_name = None
    # "maintainers" counts resolved identity edges, and it is routinely zero for
    # a healthy run: a Toolsadmin page lists human display names, and a name
    # with no account behind it is stored as an unresolved attribution rather
    # than admitted to the identity graph. Reporting only that zero left no way
    # to tell "nobody was listed" from "everybody listed was unresolvable", so
    # the counts either side of it are reported too.
    return {
        "tools": checked,
        "pages": fetched,
        "pagesMissing": missing,
        "listed": listed,
        "maintainers": found,
        "failed": failed,
        "requests": request_count,
        "durableToolsSkipped": len(all_rows) - len(rows),
        "cycleComplete": cycle_complete,
        "remaining": max(0, len(rows) - start - checked) if not cycle_complete else 0,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--limit", type=int, default=job_config.strict_int("MAINTAINER_BACKFILL_LIMIT", DEFAULT_LIMIT))
    parser.add_argument(
        "--min-interval-seconds",
        type=float,
        default=job_config.strict_float("MAINTAINER_BACKFILL_MIN_INTERVAL_SECONDS", DEFAULT_MIN_INTERVAL_SECONDS),
    )
    args = parser.parse_args(argv)
    return job_runner.run_job(
        "maintainer-backfill",
        lambda: run(limit=args.limit, min_interval_seconds=args.min_interval_seconds),
        lock=True,
    )


if __name__ == "__main__":  # pragma: no cover - operator entrypoint
    raise SystemExit(main())

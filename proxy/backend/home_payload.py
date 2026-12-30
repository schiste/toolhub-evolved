# SPDX-License-Identifier: GPL-3.0-or-later
"""One composed payload for the landing page.

The homepage needed nine separate reads, and not in parallel: the tool
summaries and the "most listed" ordering both depend on knowing which tools
are on the page, so they could only start after the list and search reads came
back. Measured in a browser, that was ~1.6s of wall clock spent on requests
the server answers in tens of milliseconds — the cost was the round trips and
the dependency between them, not the work.

Everything here already exists locally: the canonical replica, persisted list
collections, and summaries in tool_summary_cache. Composing them server
side turns the landing page into one request, and caching the composition
turns the common case into a single cache read.

No request-time network access is permitted here.
"""

from __future__ import annotations

import json
from datetime import timedelta
from threading import Lock
from typing import TYPE_CHECKING, TypedDict

from backend import api_cache, cache_json, canonical_tools, catalog_read
from backend.failure_reporting import report_failure
from backend.models import utcnow

if TYPE_CHECKING:
    from collections.abc import Callable
    from datetime import datetime

    from backend.tool_summaries import SummaryRead


class _MemoryCache(TypedDict, total=False):
    expires_at: datetime
    payload: dict[str, object]


# Bump when the payload shape changes, so old cached rows are ignored rather
# than deserialized into a shape the client no longer understands.
HOME_CACHE_VERSION = 3
HOME_FRESH_SECONDS = 5 * 60
HOME_STALE_SECONDS = 24 * 60 * 60
# Short per-worker copy in front of the shared cache, so a burst of landing-page
# hits does not each pay a ToolsDB read for the same blob.
HOME_MEMORY_FRESH_SECONDS = 30

FEATURED_LIST_COUNT = 6
RECENT_TOOL_COUNT = 5
# Lists are read only to count memberships ("in N lists", and the ordering of
# the most-listed section). Bounded: the catalog is well under this today, and
# a runaway page count must not turn one landing-page request into a crawl.
MEMBERSHIP_PAGE_SIZE = 50
MEMBERSHIP_MAX_PAGES = 4

_CACHE: _MemoryCache = {}
_CACHE_LOCK = Lock()


def _cache_url() -> str:
    """Return the stable synthetic URL for the shared cache row."""
    return f"https://toolhub-evolved.local/v1/home/?version={HOME_CACHE_VERSION}"


def _results(payload: object) -> list[dict[str, object]]:
    """Return the `results` array of a Toolhub collection response."""
    if not isinstance(payload, dict):
        return []
    results = payload.get("results")
    return [row for row in results if isinstance(row, dict)] if isinstance(results, list) else []


def _tool_names(tools: list[dict[str, object]]) -> list[str]:
    """Return the distinct tool names in a list of tool records, in order."""
    seen: list[str] = []
    for tool in tools:
        name = str(tool.get("name") or "").strip()
        if name and name not in seen:
            seen.append(name)
    return seen


def _listed_tools(row: dict[str, object]) -> list[dict[str, object]]:
    tools = row.get("tools")
    return [tool for tool in tools if isinstance(tool, dict)] if isinstance(tools, list) else []


def _featured_lists() -> list[dict[str, object]]:
    """Return the administrator-featured lists, with their embedded tools."""
    payload = catalog_read.collection_payload(
        "/api/lists/", {"featured": "true", "page_size": FEATURED_LIST_COUNT}, include_replica=False
    )
    return [
        {
            key: ([canonical_tools.compact_record(tool) for tool in _listed_tools(row)] if key == "tools" else value)
            for key, value in row.items()
            if key in {"id", "title", "description", "featured", "published", "tools"}
        }
        for row in _results(payload)
    ]


def _recent_tools() -> list[dict[str, object]]:
    """Return the most recently modified tools."""
    payload = catalog_read.search_payload(
        {
            "ordering": "-modified_date",
            "page_size": RECENT_TOOL_COUNT,
            "include_facets": "false",
            "view": "card",
        }
    )
    return _results(payload)


def _memberships() -> dict[str, list[dict[str, str]]]:
    """Map each tool name to the public lists containing it.

    This is what the browser used to compute by crawling every page of
    the locally persisted list collection on a cold visit. Keeping this merge
    server-side prevents list membership expansion from blocking first paint.
    the most-listed ordering. Server side each page is a cache hit.
    """
    memberships: dict[str, list[dict[str, str]]] = {}
    for page in range(1, MEMBERSHIP_MAX_PAGES + 1):
        payload = catalog_read.collection_payload(
            "/api/lists/", {"page_size": MEMBERSHIP_PAGE_SIZE, "page": page}, include_replica=False
        )
        rows = _results(payload)
        for row in rows:
            if row.get("published") is False:
                continue  # count only public/curated lists
            entry = {"id": str(row.get("id") or ""), "title": str(row.get("title") or "Untitled list")}
            for tool in _listed_tools(row):
                name = str(tool.get("name") or "").strip()
                if name:
                    memberships.setdefault(name, []).append(entry)
        if not rows or not (isinstance(payload, dict) and payload.get("next")):
            break
    return memberships


def build(summaries_for: Callable[[list[str]], SummaryRead]) -> dict[str, object]:
    """Compose the landing-page payload from data the server already holds."""
    lists = _featured_lists()
    recent = _recent_tools()
    featured_tools = [tool for row in lists for tool in _listed_tools(row)]
    names = _tool_names([*featured_tools, *recent])
    memberships = _memberships()
    read = summaries_for(names)
    replica = catalog_read.replica_status()
    return {
        "totalTools": replica["recordCount"],
        "lists": lists,
        "recentTools": recent,
        # Keyed by tool name so the client can attach without another round trip.
        "summaries": read.results,
        "endorsements": {name: memberships.get(name, []) for name in names},
        "replica": replica,
        "source": "local",
        "cachePolicy": {
            "summary": "Composed server-side from the local catalog replica and local summaries.",
            "upstream": False,
        },
    }


def _remember(payload: dict[str, object]) -> None:
    """Keep a short-lived per-worker copy in front of the shared cache."""
    with _CACHE_LOCK:
        _CACHE["payload"] = payload
        _CACHE["expires_at"] = utcnow() + timedelta(seconds=HOME_MEMORY_FRESH_SECONDS)


def _remembered() -> dict[str, object] | None:
    """Return the per-worker copy while it is fresh."""
    with _CACHE_LOCK:
        expires_at = _CACHE.get("expires_at")
        if expires_at is None or expires_at <= utcnow():
            return None
        return _CACHE.get("payload")


def _shared(*, allow_stale: bool = False) -> dict[str, object] | None:
    """Read a composed payload from the shared cache.

    Stale is opt-in, and only used when a rebuild fails. Serving stale freely
    would mean that once this row was written the landing page never refreshed
    again until the row expired a day later.
    """
    cached = api_cache.get(_cache_url(), allow_stale=allow_stale)
    if cached is None:
        return None
    return cache_json.object_payload(cached.body, lists=("lists",))


def payload(summaries_for: Callable[[list[str]], SummaryRead]) -> dict[str, object]:
    """Return the landing-page payload, composing it only when nothing is cached."""
    remembered = _remembered()
    if remembered is not None:
        return remembered
    shared = _shared()
    if shared is not None:
        _remember(shared)
        return shared
    try:
        composed = build(summaries_for)
    except Exception:
        report_failure("home_payload.payload")
        # Upstream is unreachable or a read failed. A day-old landing page beats
        # an error page, and the shared row is kept for exactly this.
        stale = _shared(allow_stale=True)
        if stale is not None:
            _remember(stale)
            return stale
        raise
    body = json.dumps(composed, sort_keys=True, separators=(",", ":")).encode("utf-8")
    api_cache.put_success(
        _cache_url(),
        api_cache.CacheableResponse(status=200, content_type="application/json", body=body),
        fresh_seconds=HOME_FRESH_SECONDS,
        stale_if_error_seconds=HOME_STALE_SECONDS,
    )
    _remember(composed)
    return composed


def invalidate() -> int:
    """Drop the composed payload after a change that affects the landing page."""
    with _CACHE_LOCK:
        _CACHE.pop("expires_at", None)
        _CACHE.pop("payload", None)
    return api_cache.invalidate_url(_cache_url())

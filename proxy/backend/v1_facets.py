# SPDX-License-Identifier: GPL-3.0-or-later
"""Public read-only facet discovery endpoints.

Answers "which tools carry signal X" (dependencies, Wikimedia APIs,
technologies) plus declared metadata, from the catalog_facet_values index. Every response
carries coverage metadata: analyzer facets exist only for tools whose source
repository has been scanned, so an empty result must never read as "no tool
does this."
"""

from __future__ import annotations

from datetime import timedelta
from threading import Lock
from time import monotonic
from typing import TYPE_CHECKING, Generic, TypeVar

from flask import Blueprint, Response, jsonify, request

from backend import canonical_tools, db, discovery_repository, facet_names, security, tool_facets
from backend.discovery_repository import dependency_values

if TYPE_CHECKING:
    from collections.abc import Callable

    from sqlalchemy.orm import Session

v1_facets_bp = Blueprint("v1_facets", __name__)

# The discovery request vocabulary, including stable aliases, is owned by one
# boundary module. In particular, legacy ``technology`` remains detected while
# declared metadata is exposed unambiguously as ``declared_technology``.
FILTER_PARAMS = facet_names.DISCOVERY_PUBLIC_TO_STORAGE
DEFAULT_LIMIT = 25
# Hard-capped by the canonical serializer: tools_by_name truncates its input
# to MAX_QUERY_NAMES (canonical_tools.py:23,294), so asking for more would
# return husk records with empty titles for everything past the cap.
MAX_LIMIT = canonical_tools.MAX_QUERY_NAMES


def coverage(s: Session) -> dict[str, int]:
    """Scanned-vs-total tool counts every facet answer must disclose."""
    total = discovery_repository.tool_count(s)
    return {"scannedTools": tool_facets.scanned_tool_count(s), "totalTools": total}


VALUES_MAX_AGE = timedelta(minutes=15)
_T = TypeVar("_T")
_ValueCounts = tuple[list[dict[str, object]], int]


class _Snapshot(Generic[_T]):
    """Serialize fills for one field, including the shared coverage counts."""

    def __init__(self) -> None:
        self._lock = Lock()
        self._cached: tuple[float, _T] | None = None

    def read(self, load: Callable[[Session], _T]) -> _T:
        with self._lock:
            if self._cached is None or monotonic() >= self._cached[0]:
                with db.session_scope() as s:
                    result = load(s)
                self._cached = (monotonic() + VALUES_MAX_AGE.total_seconds(), result)
            return self._cached[1]


class _FacetCache:
    def __init__(self) -> None:
        self.values = {name: _Snapshot[_ValueCounts]() for name in facet_names.DISCOVERY_STORAGE_TO_PUBLIC}
        self.coverage = _Snapshot[dict[str, int]]()


_cache = _FacetCache()


def clear_cache() -> None:
    """Detach in-flight fills so they cannot repopulate the new cache."""
    global _cache  # noqa: PLW0603 - atomically replace both per-worker caches
    _cache = _FacetCache()


def cached_coverage() -> dict[str, int]:
    """Return a private copy of the worker's 15-minute coverage counts."""
    return dict(_cache.coverage.read(coverage))


def cached_facet_values(facet_type: str, *, limit: int) -> dict[str, object]:
    """Serve all limits from one bounded, ranked prefix per storage field."""
    clamped = max(1, min(tool_facets.MAX_VALUE_RESULTS, int(limit or tool_facets.DEFAULT_VALUE_RESULTS)))
    field = str(facet_type or "").strip()
    snapshot = _cache.values.get(field)
    if snapshot is None:
        return {"values": [], "totalValues": 0}

    def load(s: Session) -> _ValueCounts:
        values = tool_facets.facet_value_counts(s, field, limit=tool_facets.MAX_VALUE_RESULTS)
        return values, tool_facets.count_facet_values(s, field)

    values, total = snapshot.read(load)
    return {"values": [dict(row) for row in values[:clamped]], "totalValues": total}


def _public_matched(matched: list[dict[str, object]]) -> list[dict[str, object]]:
    """Translate storage fields to canonical discovery response names."""
    public_rows = []
    for row in matched:
        public = facet_names.to_public(str(row.get("facet") or ""))
        if public is not None:
            public_rows.append({**row, "facet": public})
    return public_rows


def tool_summaries(names: list[str], *, matched_by_tool: dict[str, list[dict[str, object]]]) -> list[dict[str, object]]:
    """Shared discovery tool shape, derived from cached canonical records.

    One shape across search, facets, and (later) the MCP tools, so clients
    never branch on which retrieval route produced a tool.
    """
    records = canonical_tools.tools_by_name(names)
    summaries: list[dict[str, object]] = []
    for name in names:
        payload = records.get(name)
        record = payload.get("record") if payload else None
        source = record if isinstance(record, dict) else {}
        keywords = source.get("keywords")
        summaries.append(
            {
                "name": name,
                "title": str(source.get("title") or ""),
                "description": str(source.get("description") or ""),
                "url": str(source.get("url") or ""),
                "tool_type": str(source.get("tool_type") or ""),
                # null (not "") when absent — the published tool-record
                # contract, which the future /v1/similar-tools/ also honors.
                "repository": str(source["repository"]) if source.get("repository") else None,
                "deprecated": bool(source.get("deprecated")),
                "keywords": [str(k) for k in keywords] if isinstance(keywords, list) else [],
                "matched": _public_matched(matched_by_tool.get(name, [])),
            }
        )
    return summaries


def normalized_filters(
    s: Session, raw_by_param: dict[str, list[object]]
) -> tuple[dict[str, list[str]], dict[str, list[str]]]:
    """Turn per-parameter raw values into backend filters, one rule for every surface.

    Returns (filters keyed by facet type, applied echo keyed by the caller's
    parameter name so responses round-trip into new requests). A parameter
    with no non-blank value is not a filter and is skipped. An UNKNOWN value
    is still a filter: it legitimately matches nothing, it does not
    invalidate the request. Emptiness is decided on the raw request values,
    never on the dependency-expansion result — tools_matching_facets/
    count_matching treat an asked-for-but-empty value list as matching
    nothing (they must never drop it, which would widen the AND).
    """
    filters: dict[str, list[str]] = {}
    applied: dict[str, list[str]] = {}
    for param, facet_type in FILTER_PARAMS.items():
        raw_values = raw_by_param.get(param) or []
        requested = sorted({str(v).strip().casefold() for v in raw_values if str(v).strip()})
        if not requested:
            continue
        values = dependency_values(s, requested) if facet_type == "dependency" else requested
        cleaned = sorted({str(v).strip().casefold() for v in values if str(v).strip()})
        filters[facet_type] = sorted(set(filters.get(facet_type, [])) | set(cleaned))
        applied[param] = cleaned or requested
    return filters, applied


@v1_facets_bp.route("/v1/facets/tools/")
def v1_facets_tools() -> Response | tuple[Response, int]:
    """Tools matching every supplied facet filter (AND across types)."""
    if security.facet_rate_limited(request.remote_addr):
        return jsonify({"error": "rate limited, retry later"}), 429
    limit = request.args.get("limit", "")
    try:
        capped = max(1, min(MAX_LIMIT, int(limit))) if limit else DEFAULT_LIMIT
    except ValueError:
        capped = DEFAULT_LIMIT
    raw_by_param: dict[str, list[object]] = {
        param: [v for raw in request.args.getlist(param) for v in raw.split(",")] for param in FILTER_PARAMS
    }
    with db.session_scope() as s:
        filters, applied = normalized_filters(s, raw_by_param)
        if not filters:
            return jsonify({"error": "at least one facet filter is required"}), 400
        matches = tool_facets.tools_matching_facets(s, filters, limit=capped)
        # True total, not page size: 50-of-50 and 50-of-800 must differ.
        total = tool_facets.count_matching(s, filters)
    disclosed_coverage = cached_coverage()
    matched_by_tool = {m.tool_name: m.matched for m in matches}
    return jsonify(
        {
            "tools": tool_summaries([m.tool_name for m in matches], matched_by_tool=matched_by_tool),
            "total": total,
            "appliedFilters": applied,
            "coverage": disclosed_coverage,
        }
    )


@v1_facets_bp.route("/v1/facets/values/")
def v1_facets_values() -> Response | tuple[Response, int]:
    """Top distinct values for one facet type, ranked by tool adoption."""
    if security.facet_rate_limited(request.remote_addr):
        return jsonify({"error": "rate limited, retry later"}), 429
    public_type = str(request.args.get("type") or "").strip().casefold()
    facet_type = facet_names.to_storage(public_type)
    if facet_type is None:
        return jsonify({"error": f"type must be one of {sorted(FILTER_PARAMS)}"}), 400
    raw_limit = request.args.get("limit", "")
    try:
        limit = int(raw_limit) if raw_limit else tool_facets.DEFAULT_VALUE_RESULTS
    except ValueError:
        limit = tool_facets.DEFAULT_VALUE_RESULTS
    listing = cached_facet_values(facet_type, limit=limit)
    disclosed_coverage = cached_coverage()
    return jsonify(
        {
            "type": public_type,
            "values": listing["values"],
            "totalValues": listing["totalValues"],
            "coverage": disclosed_coverage,
        }
    )

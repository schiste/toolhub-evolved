# SPDX-License-Identifier: GPL-3.0-or-later
"""Deterministic graph payload built from Evolved's canonical Toolhub cache."""

from __future__ import annotations

import math
import re
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from heapq import nsmallest
from threading import Lock
from typing import TYPE_CHECKING, TypedDict

from backend import api_cache, cache_json, canonical_tools, graph_enrichment
from backend.failure_reporting import report_failure
from backend.models import utcnow
from backend.refresh_queue import submit_refresh
from backend.sync import SOURCE_LOCAL, SYNC_EVOLVED_REAL

if TYPE_CHECKING:
    from datetime import datetime


class _Edge(TypedDict):
    source: str
    target: str
    weight: float


class _Candidate(TypedDict):
    name: str
    title: str
    record: dict[str, object]
    entries: list[tuple[str, str, float]]
    richness: int


class _CacheEntry(TypedDict):
    expires_at: datetime
    payload: cache_json.PreparedJSON
    stale: bool


GRAPH_NODE_LIMITS = (250, 500, 1000, 2000, 4000)
DEFAULT_NODE_LIMIT = GRAPH_NODE_LIMITS[0]
GRAPH_SOURCE_RECORD_LIMIT = GRAPH_NODE_LIMITS[-1]
COMMUNITY_LIMIT = 8
KNN_EDGES_PER_NODE = 4
MAX_GROUPS = 24
MIN_GROUP_COVERAGE_COUNT = 2
MIN_GROUP_DISTINCT_VALUES = 2
SPARSE_EDGE_NODE_LIMIT = 1000
SPARSE_CANDIDATE_LIMIT = 160
GRAPH_CACHE_MAX_ENTRIES = 8
GRAPH_CACHE_VERSION = 5
GRAPH_FRESH_SECONDS = 6 * 60 * 60
GRAPH_STALE_SECONDS = 24 * 60 * 60
GRAPH_MEMORY_FRESH_SECONDS = 5 * 60
GROUP_BY_VALUES = ("similarity", "language", "project", "task", "use_case", "tool_type", "technology", "platform")
GROUP_BY_FIELDS = {
    "language": "available_ui_languages",
    "project": "for_wikis",
    "task": "tasks",
    "use_case": "audiences",
    "tool_type": "tool_type",
    "technology": "technology_used",
    "platform": "technology_used",
}
PLATFORM_ALIASES = {
    "toolforge": "Toolforge",
    "kubernetes": "Kubernetes",
    "paws": "PAWS",
    "cloud vps": "Wikimedia Cloud VPS",
    "wikimedia cloud vps": "Wikimedia Cloud VPS",
    "wikimedia cloud services": "Wikimedia Cloud Services",
}
PROJECT_ALIASES = {
    "commons": "Wikimedia Commons",
    "commons.wikimedia.org": "Wikimedia Commons",
    "commonswiki": "Wikimedia Commons",
    "wikidata": "Wikidata",
    "wikidata.org": "Wikidata",
    "wikidatawiki": "Wikidata",
    "www.wikidata.org": "Wikidata",
}
PROJECT_FAMILY_ALIASES = {
    "wikipedia.org": "Wikipedia",
    "wikibooks.org": "Wikibooks",
    "wikinews.org": "Wikinews",
    "wikiquote.org": "Wikiquote",
    "wikisource.org": "Wikisource",
    "wikiversity.org": "Wikiversity",
    "wikivoyage.org": "Wikivoyage",
    "wiktionary.org": "Wiktionary",
}
TERM_WEIGHTS = {
    "task": 1.4,
    "keyword": 1.0,
    "wiki": 0.8,
    "audience": 0.6,
    "type": 0.5,
}

_SPLIT_RE = re.compile(r"[\s_:/.-]+")
_FACET_LIST_RE = re.compile(r"\s*[,;]\s*")
_CACHE_LOCK = Lock()
_CACHE: dict[str, _CacheEntry] = {}
# A fixed set of normalized variants bounds lock storage independently of eviction.
_BUILD_LOCKS = {f"{limit}:{group_by}": Lock() for limit in GRAPH_NODE_LIMITS for group_by in GROUP_BY_VALUES}
_REFRESH_LOCK = Lock()
_REFRESHING: set[str] = set()
_EXECUTOR = ThreadPoolExecutor(max_workers=1, thread_name_prefix="graph-payload-cache")


def _clean_text(value: object) -> str:
    return str(value or "").strip()


def _localized_text(value: object) -> str:
    if isinstance(value, str):
        return value.strip()
    if isinstance(value, dict):
        for key in ("en", "mul"):
            text = _clean_text(value.get(key))
            if text:
                return text
        for text in value.values():
            clean = _clean_text(text)
            if clean:
                return clean
    return ""


def _string_list(value: object) -> list[str]:
    if isinstance(value, list):
        return [_clean_text(item) for item in value if _clean_text(item)]
    text = _clean_text(value)
    return [text] if text else []


def _term(value: str) -> str:
    return " ".join(part for part in _SPLIT_RE.split(value.casefold()) if part)


def _human_label(value: str) -> str:
    return " ".join(part for part in _SPLIT_RE.split(value) if part).strip() or value


def _terms(record: dict[str, object]) -> list[tuple[str, str, float]]:
    out: list[tuple[str, str, float]] = []
    for key, kind in (("tasks", "task"), ("keywords", "keyword"), ("audiences", "audience")):
        for raw in _string_list(record.get(key)):
            term = _term(raw)
            if term:
                out.append((kind, term, TERM_WEIGHTS[kind]))
    for raw in _string_list(record.get("for_wikis")):
        if raw == "*":
            continue
        term = _term(raw)
        if term:
            out.append(("wiki", term, TERM_WEIGHTS["wiki"]))
    tool_type = _term(_clean_text(record.get("tool_type")))
    if tool_type:
        out.append(("type", tool_type, TERM_WEIGHTS["type"]))
    return out


def _richness(record: dict[str, object]) -> int:
    return sum(
        len(_string_list(record.get(key))) for key in ("keywords", "tasks", "audiences", "for_wikis", "technology_used")
    )


def _idf(term_sets: list[set[str]]) -> dict[str, float]:
    total = max(1, len(term_sets))
    counts = Counter(term for terms in term_sets for term in terms)
    return {term: math.log((1 + total) / (1 + count)) + 1 for term, count in counts.items()}


def _vector(entries: list[tuple[str, str, float]], idf: dict[str, float]) -> dict[str, float]:
    vector: dict[str, float] = {}
    for kind, term, weight in entries:
        key = f"{kind}:{term}"
        vector[key] = vector.get(key, 0.0) + weight * idf.get(key, 1.0)
    return vector


def _cosine(a: dict[str, float], b: dict[str, float], a_norm: float, b_norm: float) -> float:
    if not a or not b:
        return 0.0
    smaller, larger = (a, b) if len(a) < len(b) else (b, a)
    dot = sum(value * larger.get(key, 0.0) for key, value in smaller.items())
    if dot <= 0:
        return 0.0
    return dot / (a_norm * b_norm) if a_norm and b_norm else 0.0


def _sorted_pair(a: str, b: str) -> tuple[str, str]:
    return (a, b) if a < b else (b, a)


def _neighbors(source: str, terms: dict[str, float], inverted: dict[str, set[str]], *, sparse: bool) -> set[str]:
    """Retain every dense overlap, even for very common terms."""
    candidates: set[str] = set()
    if not sparse:
        for term in terms:
            candidates.update(inverted[term])
        candidates.discard(source)
        return candidates
    overlaps: Counter[str] = Counter()
    for term in terms:
        overlaps.update(inverted[term])
    overlaps.pop(source, None)
    return set(nsmallest(SPARSE_CANDIDATE_LIMIT, overlaps, key=lambda name: (-overlaps[name], name)))


def _knn_edges(names: list[str], vectors: dict[str, dict[str, float]], *, sparse: bool = False) -> list[_Edge]:
    """Score only overlapping vectors, with deterministic directed tie breaks."""
    inverted: dict[str, set[str]] = defaultdict(set)
    lengths: dict[str, float] = {}
    for name in names:
        vector = vectors.get(name, {})
        lengths[name] = math.sqrt(sum(value * value for value in vector.values()))
        for term in vector:
            inverted[term].add(name)

    edge_map: dict[tuple[str, str], float] = {}
    for source in names:
        vector = vectors.get(source, {})
        candidates = _neighbors(source, vector, inverted, sparse=sparse)
        scored = (
            (-_cosine(vector, vectors[target], lengths[source], lengths[target]), target) for target in candidates
        )
        for negative, target in nsmallest(KNN_EDGES_PER_NODE, scored):
            if negative < 0:
                key = _sorted_pair(source, target)
                edge_map[key] = max(edge_map.get(key, 0.0), -negative)
    return [
        {"source": source, "target": target, "weight": round(weight, 4)}
        for (source, target), weight in sorted(edge_map.items())
    ]


def _detect_communities(names: list[str], edges: list[_Edge]) -> dict[str, str]:
    labels = {name: name for name in sorted(names)}
    adjacency: dict[str, list[tuple[str, float]]] = {name: [] for name in labels}
    for edge in edges:
        source = str(edge.get("source") or "")
        target = str(edge.get("target") or "")
        if source not in adjacency or target not in adjacency:
            continue
        weight = float(edge.get("weight") or 0)
        adjacency[source].append((target, weight))
        adjacency[target].append((source, weight))
    for _pass in range(8):
        changed = False
        for name in sorted(labels):
            scores: dict[str, float] = defaultdict(float)
            for neighbor, weight in adjacency[name]:
                scores[labels[neighbor]] += weight
            best_label = labels[name]
            best_score = -1.0
            for label, score in scores.items():
                if score > best_score or (score == best_score and label < best_label):
                    best_label = label
                    best_score = score
            if best_score >= 0 and best_label != labels[name]:
                labels[name] = best_label
                changed = True
        if not changed:
            break
    return labels


def _ranked_terms(items: list[_Candidate]) -> list[str]:
    counts: Counter[str] = Counter()
    for item in items:
        record = item["record"]
        for key in ("keywords", "tasks", "audiences"):
            for raw in _string_list(record.get(key)):
                label = _human_label(raw)
                if label:
                    counts[label] += 1
    return [label for label, _count in sorted(counts.items(), key=lambda item: (-item[1], item[0].casefold()))]


def _communities(
    selected: list[_Candidate], labels: dict[str, str]
) -> tuple[dict[str, int | str], list[dict[str, object]]]:
    grouped: dict[str, list[_Candidate]] = defaultdict(list)
    for item in selected:
        grouped[labels.get(item["name"], item["name"])].append(item)
    ordered = sorted(grouped.items(), key=lambda item: (-len(item[1]), item[0]))
    kept = ordered[:COMMUNITY_LIMIT]
    remap = {label: index for index, (label, _items) in enumerate(kept)}
    node_communities: dict[str, int | str] = {
        item["name"]: remap.get(labels.get(item["name"], item["name"]), "other") for item in selected
    }
    used_terms: set[str] = set()
    meta: list[dict[str, object]] = []
    for index, (_label, items) in enumerate(kept):
        label = next((term for term in _ranked_terms(items) if term.casefold() not in used_terms), None)
        if label:
            used_terms.add(label.casefold())
        else:
            label = f"Cluster {index + 1}"
        meta.append({"id": index, "label": label, "size": len(items)})
    return node_communities, meta


def _normalize_limit(value: str | float | None) -> int:
    if value is None:
        return DEFAULT_NODE_LIMIT
    try:
        requested = int(value)
    except (TypeError, ValueError):
        return DEFAULT_NODE_LIMIT
    return min(GRAPH_NODE_LIMITS, key=lambda limit: (abs(limit - requested), limit))


def _normalize_group_by(value: object) -> str:
    group_by = _clean_text(value)
    return group_by if group_by in GROUP_BY_VALUES else "similarity"


def _group_label(value: str) -> str:
    return _human_label(value) if value not in {"*", "other"} else "Other"


def _facet_value(value: str) -> tuple[str, str] | None:
    clean = " ".join(value.split()).strip()
    if not clean or clean == "*":
        return None
    return clean.casefold(), _group_label(clean)


def _technology_parts(record: dict[str, object]) -> list[str]:
    """Normalize free-form Toolhub technology entries without changing canonical records."""
    parts: list[str] = []
    for raw in _string_list(record.get("technology_used")):
        parts.extend(part for part in _FACET_LIST_RE.split(raw) if part)
    return parts


def _project_value(value: str) -> str:
    clean = " ".join(value.split()).strip().rstrip("/")
    key = clean.casefold()
    if key in PROJECT_ALIASES:
        return PROJECT_ALIASES[key]
    if key.startswith("*.") and key[2:] in PROJECT_FAMILY_ALIASES:
        return PROJECT_FAMILY_ALIASES[key[2:]]
    return clean


def _facet_strings(record: dict[str, object], group_by: str) -> list[str]:
    if group_by == "project":
        return [_project_value(value) for value in _string_list(record.get(GROUP_BY_FIELDS[group_by]))]
    if group_by not in {"technology", "platform"}:
        return _string_list(record.get(GROUP_BY_FIELDS[group_by]))
    parts = _technology_parts(record)
    if group_by == "platform":
        return [PLATFORM_ALIASES[part.casefold()] for part in parts if part.casefold() in PLATFORM_ALIASES]
    return [part for part in parts if part.casefold() not in PLATFORM_ALIASES]


def _group_data(
    selected: list[_Candidate],
    group_by: str,
    node_communities: dict[str, int | str],
    community_meta: list[dict[str, object]],
) -> tuple[dict[str, int | str], list[dict[str, object]], dict[str, list[int | str]]]:
    if group_by == "similarity":
        community_groups = {str(item["id"]): item for item in community_meta}
        community_counts = Counter(str(node_communities.get(item["name"], "other")) for item in selected)
        if community_counts.get("other"):
            community_groups["other"] = {"id": "other", "label": "Other", "size": community_counts["other"]}
        meta = [community_groups[key] for key in sorted(community_groups, key=lambda key: (key == "other", str(key)))]
        community_primary = {item["name"]: node_communities.get(item["name"], "other") for item in selected}
        community_values = {item["name"]: [community_primary[item["name"]]] for item in selected}
        return community_primary, meta, community_values

    counts: Counter[str] = Counter()
    labels: dict[str, str] = {}
    values_by_name: dict[str, list[str]] = {}
    for item in selected:
        normalized = [_facet_value(value) for value in _facet_strings(item["record"], group_by)]
        values = sorted({value[0] for value in normalized if value is not None})
        for value in normalized:
            if value is not None:
                labels.setdefault(value[0], value[1])
        values_by_name[item["name"]] = values
        counts.update(values)
    ordered = sorted(counts, key=lambda value: (-counts[value], value))
    kept = ordered[: MAX_GROUPS - 1]
    group_ids = {value: index for index, value in enumerate(kept)}
    primary: dict[str, int | str] = {}
    memberships: dict[str, list[int | str]] = {}
    other_size = 0
    for item in selected:
        values = values_by_name[item["name"]]
        groups = sorted(group_ids[value] for value in values if value in group_ids)
        memberships[item["name"]] = [*groups]
        primary[item["name"]] = groups[0] if groups else "other"
        if not groups:
            other_size += 1
    meta = [
        {"id": group, "label": labels[value], "size": counts[value]}
        for value, group in ((value, group_ids[value]) for value in kept)
    ]
    if other_size:
        meta.append({"id": "other", "label": "Other", "size": other_size})
    return primary, meta, memberships


def _grouping_coverage(selected: list[_Candidate]) -> list[dict[str, object]]:
    total = len(selected)
    metadata: list[dict[str, object]] = [
        {
            "id": "similarity",
            "covered": total,
            "total": total,
            "coverage": 1.0 if total else 0.0,
            "distinctValues": 0,
            "enabled": True,
        }
    ]
    for group_by in GROUP_BY_FIELDS:
        values_by_name = {
            item["name"]: {
                normalized[0]
                for value in _facet_strings(item["record"], group_by)
                if (normalized := _facet_value(value)) is not None
            }
            for item in selected
        }
        covered = sum(bool(values) for values in values_by_name.values())
        distinct = len({value for values in values_by_name.values() for value in values})
        coverage = covered / total if total else 0.0
        metadata.append(
            {
                "id": group_by,
                "covered": covered,
                "total": total,
                "coverage": round(coverage, 4),
                "distinctValues": distinct,
                "enabled": covered >= MIN_GROUP_COVERAGE_COUNT and distinct >= MIN_GROUP_DISTINCT_VALUES,
            }
        )
    return metadata


def build(*, limit: int = DEFAULT_NODE_LIMIT, group_by: str = "similarity") -> dict[str, object]:
    """Build a graph payload without making upstream Toolhub requests."""
    limit = _normalize_limit(limit)
    group_by = _normalize_group_by(group_by)
    rows = graph_enrichment.merge_cached_records(canonical_tools.records(limit=GRAPH_SOURCE_RECORD_LIMIT))
    candidates: list[_Candidate] = []
    for row in rows:
        record = row.get("record") if isinstance(row, dict) else None
        if not isinstance(record, dict):
            continue
        name = _clean_text(record.get("name") or row.get("toolName"))
        if not name or not (_string_list(record.get("keywords")) or _string_list(record.get("tasks"))):
            continue
        entries = _terms(record)
        if not entries:
            continue
        candidates.append(
            {
                "name": name,
                "title": _localized_text(record.get("title")) or name,
                "record": record,
                "entries": entries,
                "richness": _richness(record),
            }
        )

    candidates.sort(key=lambda item: (-item["richness"], item["title"].casefold(), item["name"]))
    selected = candidates[:limit]
    names = [item["name"] for item in selected]
    term_sets = [{f"{kind}:{term}" for kind, term, _weight in item["entries"]} for item in candidates]
    idf = _idf(term_sets)
    vectors = {item["name"]: _vector(item["entries"], idf) for item in selected}
    edges = _knn_edges(names, vectors, sparse=len(selected) > SPARSE_EDGE_NODE_LIMIT)
    labels = _detect_communities(names, edges)
    node_communities, community_meta = _communities(selected, labels)
    node_groups, group_meta, group_values = _group_data(selected, group_by, node_communities, community_meta)
    clustered = len(selected) > SPARSE_EDGE_NODE_LIMIT
    degree: Counter[str] = Counter()
    for edge in edges:
        degree[str(edge["source"])] += 1
        degree[str(edge["target"])] += 1
    nodes = [
        {
            "id": item["name"],
            "title": item["title"],
            "community": node_communities.get(item["name"], 0),
            "weight": degree[item["name"]],
            "endorsement": 0,
            "fits": False,
            "projects": _string_list(item["record"].get("for_wikis")),
            "languages": _string_list(item["record"].get("available_ui_languages")),
            "group": node_groups.get(item["name"], 0),
            "groupValues": group_values.get(item["name"], []),
        }
        for item in selected
    ]
    return {
        "nodes": nodes,
        "edges": edges,
        "communities": len(community_meta),
        "communityMeta": community_meta,
        "groupBy": group_by,
        "groupMeta": group_meta,
        "layout": "clustered" if clustered else "force",
        "nodeLimit": limit,
        "availableNodeLimits": list(GRAPH_NODE_LIMITS),
        "availableGroupings": list(GROUP_BY_VALUES),
        "groupingMeta": _grouping_coverage(selected),
        "truncated": max(0, len(candidates) - len(selected)),
        "generatedAt": utcnow().isoformat(timespec="seconds") + "Z",
        "source": SOURCE_LOCAL,
        "syncStatus": SYNC_EVOLVED_REAL,
        "cachePolicy": {
            "canonical": True,
            "upstream": False,
            "summary": (
                "Derived from Evolved's canonical Toolhub cache plus provenance-aware materialized facets; "
                "no browser-side upstream crawl."
            ),
        },
    }


def _cache_url(limit: int, group_by: str) -> str:
    """Return the stable synthetic URL used for the shared ToolsDB cache row."""
    return f"https://toolhub-evolved.local/v1/graph/?limit={limit}&groupBy={group_by}&version={GRAPH_CACHE_VERSION}"


def _remember(cache_key: str, graph: cache_json.PreparedJSON, *, stale: bool = False) -> None:
    """Keep the most recently used variants in worker memory."""
    with _CACHE_LOCK:
        _CACHE.pop(cache_key, None)
        if len(_CACHE) >= GRAPH_CACHE_MAX_ENTRIES:
            _CACHE.pop(next(iter(_CACHE)))
        _CACHE[cache_key] = {
            "payload": graph,
            "expires_at": utcnow() + timedelta(seconds=GRAPH_MEMORY_FRESH_SECONDS),
            "stale": stale,
        }


def _remembered(cache_key: str, *, allow_stale: bool = True) -> cache_json.PreparedJSON | None:
    """Promote hits without extending their expiry or losing a pending refresh."""
    with _CACHE_LOCK:
        entry = _CACHE.pop(cache_key, None)
        if entry is None or entry["expires_at"] <= utcnow():
            return None
        _CACHE[cache_key] = entry
        return entry["payload"] if allow_stale or not entry["stale"] else None


def _shared_payload(limit: int, group_by: str) -> tuple[dict[str, object], bool] | None:
    """Read a valid fresh-or-stale graph payload from the shared ToolsDB cache."""
    cached = api_cache.get(_cache_url(limit, group_by), allow_stale=True)
    if cached is None:
        return None
    graph = cache_json.object_payload(cached.body, lists=("nodes", "edges"))
    return (graph, cached.stale) if graph is not None else None


def _build_and_store(limit: int, group_by: str, cache_key: str) -> cache_json.PreparedJSON:
    """Build once, then publish the payload to both shared and worker caches."""
    graph = build(limit=limit, group_by=group_by)
    encoded = cache_json.prepare(graph)
    api_cache.put_success(
        _cache_url(limit, group_by),
        api_cache.CacheableResponse(status=200, content_type="application/json", body=encoded.body),
        fresh_seconds=GRAPH_FRESH_SECONDS,
        stale_if_error_seconds=GRAPH_STALE_SECONDS,
    )
    _remember(cache_key, encoded)
    return encoded


def _refresh_worker(limit: int, group_by: str, cache_key: str) -> None:
    """Refresh a stale shared payload without putting a user back on the loader."""
    try:
        with _BUILD_LOCKS[cache_key]:
            # A foreground fill may have overtaken this queued job.
            if _remembered(cache_key, allow_stale=False) is None:
                _build_and_store(limit, group_by, cache_key)
    except Exception:  # noqa: BLE001 - stale graph remains usable when a background refresh fails.
        report_failure("graph_payload.refresh_worker")
    finally:
        with _REFRESH_LOCK:
            _REFRESHING.discard(cache_key)


def _queue_refresh(limit: int, group_by: str, cache_key: str) -> None:
    """Start at most one stale refresh per graph variant in this worker."""
    with _REFRESH_LOCK:
        if cache_key in _REFRESHING:
            return
        _REFRESHING.add(cache_key)
    submit_refresh(_EXECUTOR, _REFRESH_LOCK, _REFRESHING, (cache_key,), _refresh_worker, limit, group_by, cache_key)


def payload(
    *, limit: str | float | None = DEFAULT_NODE_LIMIT, group_by: str | None = "similarity", force_refresh: bool = False
) -> dict[str, object]:
    """Return an independent graph mapping for non-HTTP consumers."""
    return prepared(limit=limit, group_by=group_by, force_refresh=force_refresh).document()


def prepared(
    *, limit: str | float | None = DEFAULT_NODE_LIMIT, group_by: str | None = "similarity", force_refresh: bool = False
) -> cache_json.PreparedJSON:
    """Return an L1/shared cached graph, refreshing stale payloads asynchronously."""
    limit = _normalize_limit(limit)
    group_by = _normalize_group_by(group_by)
    cache_key = f"{limit}:{group_by}"
    if not force_refresh:
        cached = _remembered(cache_key)
        if cached is not None:
            return cached
    with _BUILD_LOCKS[cache_key]:
        if force_refresh:
            return _build_and_store(limit, group_by, cache_key)
        cached = _remembered(cache_key)
        if cached is not None:
            return cached
        shared = _shared_payload(limit, group_by)
        if shared is None:
            return _build_and_store(limit, group_by, cache_key)
        graph, stale = shared
        encoded = cache_json.prepare(graph)
        _remember(cache_key, encoded, stale=stale)
    # An executor may run the worker inline, acquiring the same variant lock.
    if stale:
        _queue_refresh(limit, group_by, cache_key)
    return encoded

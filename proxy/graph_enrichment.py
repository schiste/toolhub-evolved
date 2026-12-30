# SPDX-License-Identifier: GPL-3.0-or-later
"""Repair and audit provenance-aware graph facet materialization."""

from __future__ import annotations

from backend import graph_enrichment as enrichment
from backend import graph_payload, job_config, job_runner

DEFAULT_LIMIT = 5_000
MAX_LIMIT = 20_000


def _limit() -> int:
    return max(1, min(MAX_LIMIT, job_config.env_int("GRAPH_ENRICHMENT_LIMIT", DEFAULT_LIMIT)))


def _graph_rows(graph: dict[str, object], key: str) -> list[dict[str, object]]:
    rows = graph[key]
    if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
        message = f"graph {key} must contain a list of records"
        raise TypeError(message)
    return rows


def audit_payload(repair: dict[str, int]) -> dict[str, object]:
    """Return compact job health and graph-facet coverage diagnostics."""
    graph = graph_payload.build(limit=graph_payload.DEFAULT_NODE_LIMIT, group_by="technology")
    coverage = {
        item["id"]: {
            "covered": item["covered"],
            "total": item["total"],
            "coverage": item["coverage"],
            "distinctValues": item["distinctValues"],
            "enabled": item["enabled"],
        }
        for item in _graph_rows(graph, "groupingMeta")
    }
    technology_labels = [
        str(item.get("label") or "") for item in _graph_rows(graph, "groupMeta") if item.get("id") != "other"
    ]
    platform_labels = set(graph_payload.PLATFORM_ALIASES.values())
    return {
        "repair": repair,
        "status": enrichment.status_summary(),
        "nodeLimit": graph["nodeLimit"],
        "nodes": len(_graph_rows(graph, "nodes")),
        "coverage": coverage,
        "technologyPlatformLeakage": sorted(platform_labels.intersection(technology_labels)),
        "compoundTechnologyGroups": sorted(label for label in technology_labels if "," in label or ";" in label),
        "enrichmentVersion": enrichment.ENRICHMENT_VERSION,
    }


def main() -> int:
    # Per backend.job_contract: rows this pass could not enrich are reported in
    # the audit and retried by the next one, so they are not a failed sweep.
    return job_runner.run_job("graph-enrichment", lambda: audit_payload(enrichment.refresh_candidates(limit=_limit())))


if __name__ == "__main__":  # pragma: no cover - exercised through main() tests and Toolforge Jobs
    raise SystemExit(main())

# SPDX-License-Identifier: GPL-3.0-or-later
"""Guard the SQL projection and eligibility of catalog request reads."""

import ast
from pathlib import Path

# Only request readers have a projection budget. Builders and writers need
# complete state and some of them share a source file with these readers.
_CANONICAL = {"CanonicalToolCache": "tool_name record"}
_PAYLOAD = {
    "CanonicalToolCache": "tool_name record source_url source sync_status fetched_at expires_at stale_until last_error"
}
_CACHE = {"ApiCache": "url status content_type body etag last_modified expires_at"}
_MANIFEST = {"SkillSnapshot": "artifact_id repository root revision digest uri frontmatter manifest"}
READS = {
    "api_cache": {"get": _CACHE, "get_local": _CACHE, "responses_for_path": _CACHE},
    "canonical_tools": {"tools_by_name": _PAYLOAD, "search": _PAYLOAD, "records": _PAYLOAD},
    "catalog_facets": {"_aggregate_rows": {}},
    "catalog_projection": {
        "projection_payload": {
            "CatalogToolProjection": "tool_name effective_record provenance validation source_timestamps shape projection_version status refreshed_at last_error",
            "ToolAssetCache": "status source_url source_type content_type checked_at last_error",
        },
    },
    "catalog_read": {
        "tool_payload": _CANONICAL,
        "replica_status": {"ToolCatalogSyncState": "status snapshot_generation last_success_at last_completed_at"},
        "artifact_payload": {},
    },
    "community_search": {
        "_text_tool_results": _CANONICAL,
        "_relationship_tool_results": {
            **_CANONICAL,
            "Person": "id identity_quality public_id display_name",
            "ToolPersonRelationship": "tool_name relationship_type verification_status confidence evidence_count toolhub_canonical",
            "ToolRelationshipEvidence": "tool_name person_id relationship_type source method observed_name verification_status confidence evidence_url checked_at expires_at",
        },
    },
    "home_payload": {"_recent_tools": {}},
    "list_revisions": {"_changes_by_revision": {"ListRevisionChange": "revision_id added removed"}},
    "skill_snapshots": {"list_skills": _MANIFEST, "get_skill": _MANIFEST, "public_artifacts": {}},
    "tool_assets": {"cached_asset": {"ToolAssetCache": "status cached_path content_type sha256"}},
    "tool_facets": {"tools_matching_facets": {"CatalogFacetValue": "tool_name field value confidence_basis_points"}},
    "tool_repository": {
        "latest_public_health_core_statement": {"SourceAnalysisReport": "report created_at reviewed_at sync_status"},
        "latest_public_health_target": {
            "ToolHealthTarget": "last_status last_checked_at target_url last_error review_status"
        },
        "public_media": {"ToolMedia": "tool_name url title license source review_status created_at sync_status"},
    },
    "tool_summaries": {"_rows_by_name": {"ToolSummaryCache": "tool_name summary computed_at expires_at stale_until"}},
}


def _name(node):
    return getattr(node, "attr", getattr(node, "id", ""))


def _options(query, parents, constants):
    """Only credit load_only on this query, including module-level presets."""
    for kw in query.keywords:
        if kw.arg == "options" and isinstance(kw.value, (ast.List, ast.Tuple)):
            yield from kw.value.elts
    while isinstance(parent := parents.get(query), ast.Attribute) and isinstance(parents.get(parent), ast.Call):
        query = parents[parent]
        if parent.attr == "options":
            for arg in query.args:
                yield constants.get(_name(arg), arg)


def _restricted(option, entity, fields):
    return (
        isinstance(option, ast.Call)
        and _name(option.func) == "load_only"
        and any(
            k.arg == "raiseload" and isinstance(k.value, ast.Constant) and k.value.value is True
            for k in option.keywords
        )
        and bool(option.args)
        and all(isinstance(a, ast.Attribute) and _name(a.value) == entity and a.attr in fields for a in option.args)
    )


def _projection_errors(call, budgets, parents, constants):
    name = _name(call.func)
    if name not in {"select", "get", "query", "approved_reports", "with_only_columns", "add_columns"}:
        return
    args = call.args[:1] if name == "get" else call.args
    entities = {"SourceAnalysisReport"} if name == "approved_reports" else set()
    for arg in args:
        if isinstance(arg, ast.Attribute) and (model := _name(arg.value)) in budgets:
            if arg.attr not in budgets[model].split():
                yield f"omit {model}.{arg.attr} from the result"
        elif _name(arg) in budgets:
            entities.add(_name(arg))
    for model in entities:
        if model in budgets and not any(
            _restricted(opt, model, budgets[model].split()) for opt in _options(call, parents, constants)
        ):
            yield f"project {model} columns or use load_only(..., raiseload=True)"


def _bounds(module, function, calls):
    where = [node for call in calls if _name(call.func) == "where" for node in ast.walk(call)]
    if (module, function) == ("catalog_facets", "_aggregate_rows") and not any(
        isinstance(node, ast.Compare)
        and isinstance(node.ops[0], ast.LtE)
        and _name(node.comparators[0]) == "FACET_BUCKET_LIMIT"
        for node in where
    ):
        yield "limit ranked buckets per field in SQL"
    if (module, function) in {("api_cache", "get"), ("tool_summaries", "_rows_by_name")} and not any(
        isinstance(node, ast.Compare) and _name(node.left) == "expires_at" and isinstance(node.ops[0], ast.Gt)
        for node in where
    ):
        yield "filter eligibility in SQL before loading cached bodies"
    if (module, function) == ("skill_snapshots", "public_artifacts") and not any(
        isinstance(node, ast.Compare) and _name(node.left) == "artifact_id" and isinstance(node.ops[0], ast.Eq)
        for node in where
    ):
        yield "filter exact artifact IDs in SQL"
    for call in calls:
        if (
            function == "artifact_payload"
            and _name(call.func) == "public_artifacts"
            and not any(k.arg == "artifact_id" and _name(k.value) == "artifact_id" for k in call.keywords)
        ):
            yield "pass the exact artifact ID before enrichment"
        if (
            function == "_recent_tools"
            and _name(call.func) == "search_payload"
            and not any(
                k.arg == "results_only" and isinstance(k.value, ast.Constant) and k.value.value is True
                for k in call.keywords
            )
        ):
            yield "read home cards without search totals and replica metadata"


def violations(path):
    path = Path(path)
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    constants = {
        n.targets[0].id: n.value for n in tree.body if isinstance(n, ast.Assign) and isinstance(n.targets[0], ast.Name)
    }
    errors = []
    for fn in tree.body:
        if not isinstance(fn, ast.FunctionDef) or fn.name not in READS.get(path.stem, {}):
            continue
        parents = {child: node for node in ast.walk(fn) for child in ast.iter_child_nodes(node)}
        calls = [node for node in parents if isinstance(node, ast.Call)]
        if (
            path.stem == "canonical_tools"
            and fn.name == "search"
            and any(_name(call.func) in {"default_population", "complete_population"} for call in calls)
            and not any(
                _restricted(
                    constants.get(_name(arg), arg), "CanonicalToolCache", _PAYLOAD["CanonicalToolCache"].split()
                )
                for call in calls
                if _name(call.func) == "options"
                for arg in call.args
            )
        ):
            errors.append(f"{path}:{fn.lineno} project the canonical search payload")
        for call in calls:
            for error in _projection_errors(call, READS[path.stem][fn.name], parents, constants):
                errors.append(f"{path}:{call.lineno} {fn.name}: {error}")
        for error in _bounds(path.stem, fn.name, calls):
            errors.append(f"{path}:{fn.lineno} {fn.name}: {error}")
    return sorted(errors)


if __name__ == "__main__":
    findings = [error for name in READS for error in violations(f"proxy/backend/{name}.py")]
    for finding in findings:
        print(finding)
    raise SystemExit(bool(findings))

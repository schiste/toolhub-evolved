# SPDX-License-Identifier: GPL-3.0-or-later
"""Reject wildcard reads and unbounded public history or digest hydration."""

import ast
import re
from pathlib import Path

STAR = re.compile(r"\bSELECT\s+(?:DISTINCT\s+)?(?:[\w`\"]+\s*\.\s*)?\*\s*(?:FROM\b|,)", re.I)
SITES = {
    ("workers.py", "snapshot"): ("row_number", "RECENT_RUNS", "load_only", "raiseload=True"),
    ("digest_repository.py", "visible_editions"): ("load_only", "raiseload=True", ".limit("),
    ("digest_repository.py", "visible_edition"): ("load_only", "raiseload=True"),
    ("digest_repository.py", "user_subscriptions"): ("load_only", "raiseload=True"),
    ("digests.py", "facts_for_period"): ("CanonicalToolCache.record",),
    ("graph_enrichment.py", "_source_rows"): ("ToolinfoSource.last_fetched_at", "ToolinfoSourceItem.payload"),
    ("graph_enrichment.py", "_refresh_batch"): ("CanonicalToolCache.record", "ToolinfoDiscovery.payload"),
}


def violations(path):
    source = path.read_text(encoding="utf-8")
    errors = []
    for match in STAR.finditer(source):
        line = source.count("\n", 0, match.start()) + 1
        errors.append(f"{path}:{line} name the projected columns")
    route = path.stem.startswith("v1")
    if (not route and not any(name == path.name for name, _ in SITES)) or path.suffix != ".py":
        return errors
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, ast.FunctionDef) and (required := SITES.get((path.name, node.name))):
            body = ast.unparse(node)
            if not all(token in body for token in required):
                errors.append(f"{path}:{node.lineno} restore bounded projection for {node.name}")
        if route and isinstance(node, ast.FunctionDef):
            bindings = {
                name.id
                for assignment in ast.walk(node)
                if isinstance(assignment, ast.Assign) and _orm_call(assignment.value)
                for name in assignment.targets
                if isinstance(name, ast.Name)
            }
            endpoint = any(
                isinstance(d, ast.Call)
                and getattr(d.func, "attr", "") in {"get", "route", "post", "put", "delete", "patch"}
                for d in node.decorator_list
            )
            for returned in ast.walk(node):
                if not isinstance(returned, ast.Return):
                    continue
                value = returned.value
                if isinstance(value, ast.Tuple):
                    value = value.elts[0] if value.elts else None
                if isinstance(value, ast.Call) and ast.unparse(value.func).split(".")[-1] in {
                    "jsonify",
                    "json_response",
                }:
                    args = [*value.args, *(k.value for k in value.keywords)]
                elif endpoint and value is not None:
                    args = [value]
                else:
                    continue
                if any(_orm_call(arg) or isinstance(arg, ast.Name) and arg.id in bindings for arg in args):
                    errors.append(f"{path}:{returned.lineno} serialize explicit response fields")
    return errors


def _orm_call(expr):
    if not isinstance(expr, (ast.Call, ast.Attribute)):
        return False
    return (
        re.search(r"\.__dict__\b|\.(?:scalars|execute|query)\(|\b(?:s|session)\.get\([A-Z]", ast.unparse(expr))
        is not None
    )


if __name__ == "__main__":
    files = [
        p for root in ("proxy", "public_html") for p in Path(root).rglob("*") if p.suffix in {".py", ".sql", ".js"}
    ]
    results = [error for path in sorted(files) for error in violations(path)]
    for error in results:
        print(error)
    raise SystemExit(bool(results))

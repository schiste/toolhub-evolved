# SPDX-License-Identifier: GPL-3.0-or-later
"""Reject per-row database operations in jobs with independent input rows."""

import ast
from collections.abc import Iterator
from pathlib import Path

# Cursor-driven backfills, schema probes and rate-limited external requests
# are deliberately outside this rule. Check only the audited job stages.
STAGES = {
    "crawl.py": {"_ingest_items", "_store_feed", "_run_crawl_with_session"},
    "toolforge_account_sync.py": {"_replace_generation"},
    "migrate.py": {"_clean_resolver_identity_claims", "_migrate_display_attributions"},
}


def repeated_expressions(fn: ast.FunctionDef) -> Iterator[ast.AST]:
    """The first iterable is evaluated once, even in a comprehension."""
    for node in ast.walk(fn):
        if isinstance(node, (ast.For, ast.AsyncFor, ast.While)):
            if isinstance(node, ast.While):
                yield node.test
            yield from node.body
        elif isinstance(node, (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)):
            if isinstance(node, ast.DictComp):
                yield node.key
                yield node.value
            else:
                yield node.elt
            for index, generator in enumerate(node.generators):
                if index:
                    yield generator.iter
                yield from generator.ifs


def is_query(call: ast.Call, stage: str) -> bool:
    if not isinstance(call.func, ast.Attribute):
        return False
    if call.func.attr == "get":
        return ast.unparse(call.func.value) in {"s", "session"}
    if call.func.attr == "execute" and stage == "_run_crawl_with_session" and call.args:
        # Each completed URL has its own durable conditional status write.
        if ast.unparse(call.args[0]).startswith("update(CrawlerUrl).where("):
            return False
    return call.func.attr in {"execute", "query", "scalar", "scalars"}


def violations(path: Path) -> Iterator[str]:
    for fn in ast.parse(path.read_text(encoding="utf-8")).body:
        if not isinstance(fn, ast.FunctionDef) or fn.name not in STAGES[path.name]:
            continue
        calls = {node for expr in repeated_expressions(fn) for node in ast.walk(expr) if isinstance(node, ast.Call)}
        for call in sorted(calls, key=lambda node: node.lineno):
            if is_query(call, fn.name):
                yield f"{path}:{call.lineno} {fn.name}: batch database operations outside row loops"


if __name__ == "__main__":
    errors = [error for name in STAGES for error in violations(Path("proxy") / name)]
    for error in errors:
        print(error)
    raise SystemExit(bool(errors))

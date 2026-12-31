# SPDX-License-Identifier: GPL-3.0-or-later
"""Keep facet prefixes independent of the requested page size."""

import ast
from collections.abc import Iterator
from pathlib import Path


def _cache_key(node: ast.AST) -> ast.expr | None:
    caches = {"_value_cache", "_cache.values"}
    if isinstance(node, ast.Subscript) and ast.unparse(node.value) in caches:
        return node.slice
    if (
        isinstance(node, ast.Call)
        and node.args
        and isinstance(node.func, ast.Attribute)
        and node.func.attr in {"get", "setdefault"}
        and ast.unparse(node.func.value) in caches
    ):
        return node.args[0]
    return None


def violations(source: str) -> Iterator[tuple[int, str]]:
    tree = ast.parse(source)
    for node in ast.walk(tree):
        if isinstance(node, ast.Call) and ast.unparse(node.func) in {"time", "time.time"}:
            yield node.lineno, "use monotonic time for cache expiry"
    for fn in tree.body:
        if not isinstance(fn, ast.FunctionDef) or fn.name != "cached_facet_values":
            continue
        # Track the raw limit through clamps and intermediate cache keys.
        dependent = {"limit"}
        for node in sorted(ast.walk(fn), key=lambda n: getattr(n, "lineno", 0)):
            if isinstance(node, ast.Assign) and _uses(node.value, dependent):
                dependent.update(target.id for target in node.targets if isinstance(target, ast.Name))
            key = _cache_key(node)
            if key is not None and _uses(key, dependent):
                yield node.lineno, "cache one ranked prefix per storage field, independent of limit"


def _uses(expr: ast.expr, names: set[str]) -> bool:
    return any(isinstance(node, ast.Name) and node.id in names for node in ast.walk(expr))


if __name__ == "__main__":
    path = Path("proxy/backend/v1_facets.py")
    errors = [f"{path}:{line}: {issue}" for line, issue in violations(path.read_text(encoding="utf-8"))]
    if errors:
        raise SystemExit("\n".join(errors))

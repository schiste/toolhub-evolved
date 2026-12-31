# SPDX-License-Identifier: GPL-3.0-or-later
"""Keep graph cache misses and refreshes under the same per-variant lock."""

import ast
from pathlib import Path


def violations(source):
    for fn in ast.parse(source).body:
        if not isinstance(fn, ast.FunctionDef) or fn.name not in {"prepared", "_refresh_worker"}:
            continue
        guarded = set()
        for block in ast.walk(fn):
            if isinstance(block, ast.With) and any(
                ast.unparse(item.context_expr) == "_BUILD_LOCKS[cache_key]" for item in block.items
            ):
                guarded.update(ast.walk(block))
        for call in ast.walk(fn):
            if not isinstance(call, ast.Call):
                continue
            name = ast.unparse(call.func)
            if name in {"build", "_build_and_store", "_shared_payload"} and call not in guarded:
                yield call.lineno, "serialize graph fills under the variant lock"
            if name == "_queue_refresh" and call in guarded:
                yield call.lineno, "submit the refresh after releasing the variant lock"
            if (
                name == "_shared_payload"
                and call in guarded
                and not any(
                    isinstance(node, ast.Call) and ast.unparse(node.func) == "_remembered" and node.lineno < call.lineno
                    for node in guarded
                )
            ):
                yield call.lineno, "recheck the worker cache after acquiring the variant lock"


if __name__ == "__main__":
    path = Path("proxy/backend/graph_payload.py")
    errors = list(violations(path.read_text()))
    for line, issue in errors:
        print(f"{path}:{line}: {issue}")
    raise SystemExit(int(bool(errors)))

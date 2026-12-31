# SPDX-License-Identifier: GPL-3.0-or-later
"""Protect the public landing page and incomplete summary cache policies."""

import ast
from pathlib import Path


def violations(module, source):
    for fn in ast.parse(source).body:
        if not isinstance(fn, ast.FunctionDef):
            continue
        if module == "home_payload" and fn.name in {"prepared", "invalidate"}:
            guarded = {
                node
                for block in ast.walk(fn)
                if isinstance(block, ast.With)
                and any(ast.unparse(item.context_expr) == "home_memory.lock" for item in block.items)
                for node in ast.walk(block)
            }
            for call in ast.walk(fn):
                if isinstance(call, ast.Call) and call not in guarded:
                    yield call.lineno, "serialize home fills and invalidation under one lock"
                    break
        if module == "api_cache" and fn.name in {"_delete_where", "_poll_recent", "put_success"}:
            if not any(isinstance(c, ast.Call) and ast.unparse(c.func) == "_drop_home" for c in ast.walk(fn)):
                yield fn.lineno, "retire dependent home rows when changing replica inputs"
        if module == "api_cache" and fn.name == "clear":
            if not any(
                isinstance(c, ast.Call) and ast.unparse(c.func) == "home_memory.evict" for c in ast.walk(fn)
            ):
                yield fn.lineno, "clear worker state with shared state"
        if fn.name == "v1_tool_summaries":
            for call in ast.walk(fn):
                if not isinstance(call, ast.Call) or not ast.unparse(call.func).endswith(".public_json_response"):
                    continue
                if any(isinstance(n, ast.Attribute) and n.attr == "cache_meta" for n in ast.walk(call)):
                    if not any(
                        k.arg == "max_age" and isinstance(k.value, ast.IfExp) and ast.unparse(k.value.body) == "0"
                        for k in call.keywords
                    ):
                        yield call.lineno, "revalidate pending and stale summaries"


if __name__ == "__main__":
    failed = False
    for name in ("home_payload", "api_cache", "v1_tools"):
        path = Path("proxy/backend") / f"{name}.py"
        for line, issue in violations(name, path.read_text()):
            print(f"{path}:{line}: {issue}")
            failed = True
    raise SystemExit(int(failed))

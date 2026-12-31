# SPDX-License-Identifier: GPL-3.0-or-later
"""Keep repository ranking bounded as the worker streams catalog rows."""

import ast
from collections.abc import Iterator
from pathlib import Path


def _rescan(node: ast.Call) -> bool:
    """Distinguish a one-argument extremum from a constant-time limit clamp."""
    func = node.func
    if isinstance(func, ast.Name):
        return func.id in {"sorted", "heapify", "_earliest_first"} or (
            func.id in {"min", "max"} and len(node.args) == 1
        )
    return isinstance(func, ast.Attribute) and func.attr in {"sort", "heapify"}


def _catalog_errors(fn: ast.FunctionDef) -> Iterator[tuple[int, str]]:
    # Final sorting of retained entries outside the catalog loop is bounded.
    repeated = {
        node for loop in ast.walk(fn) if isinstance(loop, ast.For) for stmt in loop.body for node in ast.walk(stmt)
    }
    for call in ast.walk(fn):
        if not isinstance(call, ast.Call):
            continue
        accumulates = isinstance(call.func, ast.Attribute) and call.func.attr in {"append", "extend"}
        if call in repeated and (_rescan(call) or accumulates):
            yield call.lineno, "retain candidates in a bounded queue"
        elif (
            isinstance(call.func, ast.Name)
            and call.func.id == "sorted"
            and any(isinstance(node, ast.Attribute) and node.attr == "execute" for node in ast.walk(call))
        ):
            yield call.lineno, "sort only retained entries"


def violations(path: Path) -> Iterator[str]:
    for fn in ast.parse(path.read_text(encoding="utf-8")).body:
        if not isinstance(fn, ast.FunctionDef):
            continue
        if fn.name == "_retain_earliest":
            # The entire helper runs once per candidate, including the overflow path.
            for node in ast.walk(fn):
                if isinstance(
                    node, (ast.For, ast.While, ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)
                ) or (isinstance(node, ast.Call) and _rescan(node)):
                    yield f"{path}:{node.lineno} {fn.name}: avoid rescanning the queue per candidate"
        elif fn.name in {"candidate_tools", "partition_candidates"}:
            for line, detail in _catalog_errors(fn):
                yield f"{path}:{line} {fn.name}: {detail}"


if __name__ == "__main__":
    errors = list(violations(Path("proxy/repository_scan.py")))
    if errors:
        raise SystemExit("\n".join(errors))

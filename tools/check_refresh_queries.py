# SPDX-License-Identifier: GPL-3.0-or-later
"""Reject per-period, per-record and per-field database reads in refresh jobs."""

import ast
from collections.abc import Iterator
from pathlib import Path

TARGETS = {
    "digests.py": {"due_periods", "overdue_periods", "_period_captures"},
    "wiki_tool_store.py": {"_write"},
    "catalog_validation.py": {"_record", "_projection_fields"},
}


def _repeated(node: ast.AST) -> Iterator[ast.AST]:
    """The first iterable runs only once, unlike filters and nested iterables."""
    if isinstance(node, (ast.For, ast.AsyncFor)):
        yield from node.body
    elif isinstance(node, ast.While):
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


def _read(call: ast.Call) -> bool:
    func = call.func
    if isinstance(func, ast.Name):
        return func.id == "load_tools"
    if not isinstance(func, ast.Attribute):
        return False
    if func.attr in {"execute", "get_one", "query", "load_tools"}:
        return True
    if func.attr in {"scalar", "scalars"}:
        return bool(call.args or call.keywords)
    return func.attr == "get" and isinstance(func.value, ast.Name) and func.value.id in {"s", "session", "db_session"}


def _batch(loop: ast.AST, call: ast.Call) -> bool:
    """A windowed loader is allowed when both stride and slice cover the batch."""
    if not isinstance(loop, ast.For) or not isinstance(loop.iter, ast.Call):
        return False
    start = ast.unparse(loop.target)
    return (
        ast.unparse(loop.iter.func) == "range"
        and len(loop.iter.args) == 3
        and ast.unparse(loop.iter.args[2]) == "BATCH_SIZE"
        and ast.unparse(call.func) == "load_tools"
        and len(call.args) == 3
        and isinstance(call.args[2], ast.Subscript)
        and ast.unparse(call.args[2].slice) == f"{start}:{start} + BATCH_SIZE"
    )


def violations(path: Path) -> Iterator[str]:
    tree = ast.parse(path.read_bytes())
    functions = {node.name: node for node in tree.body if isinstance(node, ast.FunctionDef)}

    def reads(call: ast.Call) -> bool:
        # A local wrapper around a singleton lookup still costs one read per call.
        if isinstance(call.func, ast.Name) and call.func.id in functions:
            return any(isinstance(c, ast.Call) and _read(c) for c in ast.walk(functions[call.func.id]))
        return _read(call)

    for name in sorted(TARGETS[path.name] & functions.keys()):
        calls = {
            call
            for loop in ast.walk(functions[name])
            for repeated in _repeated(loop)
            for call in ast.walk(repeated)
            if isinstance(call, ast.Call) and reads(call) and not _batch(loop, call)
        }
        for call in sorted(calls, key=lambda node: node.lineno):
            yield f"{path}:{call.lineno} batch {ast.unparse(call.func)} before the loop in {name}"


if __name__ == "__main__":
    errors = [error for name in TARGETS for error in violations(Path("proxy/backend") / name)]
    if errors:
        raise SystemExit("\n".join(errors))

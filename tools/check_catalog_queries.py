# SPDX-License-Identifier: GPL-3.0-or-later
"""Catch per-item reads in catalog enrichment and repeated snapshot queries."""

import ast

MODULES = (
    "discovery_repository",
    "home_payload",
    "moderation_repository",
    "recent_owners",
    "requested_keys",
    "tool_repository",
    "v1_moderation",
    "v1_tools",
)
READS = {
    "load_tools",
    "owner_edit_tools",
    "signal_counts",
    "_cached_owner",
    "_fetch_owner",
    "tools_by_name",
    "canonical_tool",
    "collection_payload",
    "replica_rows",
    "approved_thanks_count",
    "has_approved_thanks",
}


def _name(node):
    return getattr(node, "attr", getattr(node, "id", ""))


def _calls(node):
    return (child for child in ast.walk(node) if isinstance(child, ast.Call))


def _query(call, readers):
    name = _name(call.func)
    if name in readers or name in {"execute", "query"}:
        return True
    if name in {"scalar", "scalars"}:
        # s.execute(...).scalars() is one read.
        return not (
            isinstance(call.func, ast.Attribute)
            and isinstance(call.func.value, ast.Call)
            and _name(call.func.value.func) == "execute"
        )
    # Locked updates (e.g. owner failure annotations) must stay ordered.
    return (
        name == "get"
        and isinstance(call.func, ast.Attribute)
        and _name(call.func.value) in {"s", "session"}
        and not any(k.arg == "with_for_update" and _literal(k.value) is True for k in call.keywords)
    )


def _literal(node):
    return getattr(node, "value", None)


def _repeated_parts(loop):
    # for and the first comprehension iterable are evaluated only once.
    if isinstance(loop, (ast.For, ast.AsyncFor)):
        yield from loop.body
    elif isinstance(loop, ast.While):
        yield loop.test
        yield from loop.body
    else:  # Comprehensions and generator expressions.
        if isinstance(loop, ast.DictComp):
            yield loop.key
            yield loop.value
        else:
            yield loop.elt
        yield from loop.generators[0].ifs
        yield from loop.generators[1:]


def _batch(loop, call, sizes):
    """Allow a window matching the loop stride, never a singleton lookup."""
    if not isinstance(loop, ast.For) or not isinstance(loop.iter, ast.Call):
        return False
    if _name(loop.iter.func) != "range" or len(loop.iter.args) != 3:
        return False
    stride = loop.iter.args[2]
    if _name(stride) not in sizes or not isinstance(loop.target, ast.Name):
        return False
    start = loop.target.id
    return any(
        isinstance(arg, ast.Subscript)
        and isinstance(arg.slice, ast.Slice)
        and ast.unparse(arg.slice) == f"{start}:{start} + {_name(stride)}"
        for arg in call.args
    )


def violations(path):
    with open(path, encoding="utf-8") as source:
        tree = ast.parse(source.read(), filename=str(path))
    sizes = {
        _name(node.targets[0])
        for node in tree.body
        if isinstance(node, ast.Assign)
        and isinstance(node.value, ast.Constant)
        and isinstance(node.value.value, int)
        and node.value.value > 1
    }
    # Include local helpers wrapping a read, regardless of definition order.
    functions = {}
    loops = []
    for statement in tree.body:
        calls = []
        for node in ast.walk(statement):
            if isinstance(node, ast.Call):
                calls.append(node)
            elif isinstance(
                node, (ast.For, ast.AsyncFor, ast.While, ast.GeneratorExp, ast.ListComp, ast.SetComp, ast.DictComp)
            ):
                loops.append(node)
        if isinstance(statement, (ast.FunctionDef, ast.AsyncFunctionDef)):
            functions[statement] = calls
    readers = READS.copy()
    while extra := {
        fn.name for fn, calls in functions.items() if fn.name not in readers and any(_query(c, readers) for c in calls)
    }:
        readers.update(extra)
    errors = set()
    for loop in loops:
        for part in _repeated_parts(loop):
            for call in _calls(part):
                if _query(call, readers) and not _batch(loop, call, sizes):
                    errors.add(f"{path}:{call.lineno} batch {_name(call.func)} outside the item loop")
    if str(path).endswith("home_payload.py"):
        snapshots = [
            c
            for calls in functions.values()
            for c in calls
            if _name(c.func) in {"collection_payload", "replica_rows"}
            and c.args
            and _literal(c.args[0]) == "/api/lists/"
        ]
        if len(snapshots) > 1:
            errors.add(f"{path}:{snapshots[-1].lineno} share one list snapshot")
    for fn, calls in functions.items():
        if (
            fn.name == "v1_tool_signals"
            and sum("thanks" in _name(c.func) or _name(c.func) == "signal_counts" for c in calls) > 1
        ):
            errors.add(f"{path}:{fn.lineno} combine thanks reads")
    return sorted(errors)


if __name__ == "__main__":
    findings = [error for name in MODULES for error in violations(f"proxy/backend/{name}.py")]
    for finding in findings:
        print(finding)
    raise SystemExit(bool(findings))

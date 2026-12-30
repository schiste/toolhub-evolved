# SPDX-License-Identifier: GPL-3.0-or-later
"""Check admission of external effects and read-dependent mutations."""

import ast
import re
from pathlib import Path

# Restrict full AST parsing to modules containing a potential dependent
# assignment, a route decorator, a publication or shared file creation.
READ = re.compile(r"\b(?:session|s|tx)\.get\(")
SPECIAL = ("publish_issue", "write_guard", "session_epoch")
# Use the same variable on both sides or an augmented assignment. Parse
# multiline right hand sides conservatively, including parenthesized calls.
WRITE = re.compile(r"\b(\w+\.\w+)\s*(?:[-+*/%&^|]+=|=(?!=)[^\n]*?(?:\b\1\b|[([{]\s*$))", re.M)


def _name(node):
    return getattr(node, "attr", getattr(node, "id", ""))


def _locked(node):
    return any(
        kw.arg == "with_for_update" and not (isinstance(kw.value, ast.Constant) and not kw.value.value)
        for kw in node.keywords
    )


def _scope(fn):
    pending = list(fn.body)
    while pending:
        node = pending.pop()
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            continue
        yield node
        pending.extend(ast.iter_child_nodes(node))


def _check(path, fn):
    nodes = list(_scope(fn))
    calls = [node for node in nodes if isinstance(node, ast.Call)]
    guards = {_name(getattr(dec, "func", dec)) for dec in fn.decorator_list}
    if path.name in {"v1_write.py", "v1_overlay.py"} and "write_guard" in guards and "serialize_write" not in guards:
        yield f"{path}:{fn.lineno} serialize conflicting official and overlay writes"
    for call in calls:
        if _name(call.func) == "publish_issue" and not any(
            _name(other.func) == "reserve_issue" and other.lineno < call.lineno for other in calls
        ):
            yield f"{path}:{call.lineno} reserve issue before publishing"
    reads = {}
    for n in nodes:
        if not isinstance(n, (ast.Assign, ast.AnnAssign)):
            continue
        call = n.value
        if not isinstance(call, ast.Call) or not isinstance(call.func, ast.Attribute) or call.func.attr != "get":
            continue
        if _name(call.func.value) not in {"s", "session", "tx"} or _locked(call):
            continue
        target = n.targets[0] if isinstance(n, ast.Assign) else n.target
        if isinstance(target, ast.Name):
            reads[target.id] = n.lineno
    for n in nodes:
        if not isinstance(n, (ast.Assign, ast.AugAssign, ast.AnnAssign)):
            continue
        target = n.targets[0] if isinstance(n, ast.Assign) else n.target
        if not isinstance(target, ast.Attribute) or not isinstance(target.value, ast.Name):
            continue
        var = target.value.id
        if var not in reads and target.attr != "session_epoch":
            continue
        if reads.get(var, 0) >= n.lineno or n.value is None:
            continue
        if isinstance(n, ast.AugAssign) or any(
            isinstance(t, ast.Attribute) and t.attr == target.attr and _name(t.value) == var for t in ast.walk(n.value)
        ):
            yield f"{path}:{n.lineno} lock or atomically update {var}.{target.attr}"


def _functions(tree):
    pending = [tree]
    while pending:
        n = pending.pop()
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)):
            yield n
        for field in ("body", "handlers", "orelse", "finalbody", "cases"):
            children = getattr(n, field, None)
            if isinstance(children, list):
                pending.extend(children)


def violations(path):
    source = path.read_text(encoding="utf-8")
    if path.name != "tool_assets.py" and not any(key in source for key in SPECIAL):
        if ".get(" not in source or not any(
            ".get(" in body and READ.search(body) and WRITE.search(body) for body in source.split("\ndef ")
        ):
            return []
    hits = {
        idx
        for idx, line in enumerate(source.splitlines(), 1)
        if any(key in line for key in SPECIAL) or READ.search(line)
    }
    found = set()
    for fn in _functions(ast.parse(source)):
        if fn.name == "_store_file" and path.name == "tool_assets.py":
            if any(
                isinstance(n, ast.JoinedStr) and ".tmp" in ast.unparse(n) and "digest" in ast.unparse(n)
                for n in ast.walk(fn)
            ):
                found.add(f"{path}:{fn.lineno} use an exclusive temporary file")
        start = fn.decorator_list[0].lineno if fn.decorator_list else fn.lineno
        if not hits.isdisjoint(range(start, fn.end_lineno + 1)):
            found.update(_check(path, fn))
    return sorted(found)


if __name__ == "__main__":
    errors = [e for p in sorted(Path("proxy").rglob("*.py")) for e in violations(p)]
    for error in errors:
        print(error)
    raise SystemExit(bool(errors))

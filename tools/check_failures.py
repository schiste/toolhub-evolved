# SPDX-License-Identifier: GPL-3.0-or-later
"""Reject silent infrastructure handlers and unsafe HTTP error details."""

import ast
import re
from pathlib import Path

OPERATIONAL = {"Exception", "BaseException", "SQLAlchemyError", "RequestException"}
RESPONSES = {"jsonify", "deny", "bad", "Response"}
CANDIDATE = re.compile(
    r"except\s*(?:\b(?:Exception|BaseException|SQLAlchemyError)\b|(?:requests\.)?RequestException|:|\()|raise\s+\S+\(\s*str\(|clean_error\("
)


def _name(node):
    return getattr(node, "attr", getattr(node, "id", ""))


def _operational(node):
    return node.type is None or any(_name(part) in OPERATIONAL for part in ast.walk(node.type))


def _fallback(node):
    if isinstance(node, (ast.Pass, ast.Continue, ast.Break)):
        return True
    if isinstance(node, ast.Return):
        value = node.value
        if isinstance(value, ast.Name):
            return value.id != "UPSTREAM_UNREACHABLE"
        if isinstance(value, ast.Tuple):
            return not any(isinstance(item, ast.Call) and _name(item.func) == "failure_payload" for item in value.elts)
        if isinstance(value, ast.Dict):
            return not any(
                isinstance(key, ast.Constant)
                and key.value == "errors"
                and isinstance(count, ast.Constant)
                and count.value == 1
                for key, count in zip(value.keys, value.values)
            )
        return (
            value is None
            or isinstance(value, (ast.Constant, ast.List))
            or (isinstance(value, ast.Call) and _name(value.func) in {"list", "set", "frozenset", "dict"})
        )
    return False


def _statements(tree):
    # Handlers and raises are statements. Skip expression subtrees except
    # when inspecting an actual handler or a response using clean_error.
    pending = [tree]
    while pending:
        node = pending.pop()
        yield node
        for field in ("body", "handlers", "orelse", "finalbody", "cases"):
            children = getattr(node, field, None)
            if isinstance(children, list):
                pending.extend(children)


def violations(path):
    source = path.read_text(encoding="utf-8")
    if not CANDIDATE.search(source) and not path.name.startswith("v1"):
        return []
    found = []
    tree = ast.parse(source)
    for node in ast.walk(tree) if "clean_error" in source else _statements(tree):
        if isinstance(node, ast.ExceptHandler):
            if not _operational(node):
                continue
            if len(node.body) == 1 and _fallback(node.body[0]):
                found.append(f"{path}:{node.lineno} silent infrastructure fallback")
            if not node.name:
                continue
            for part in ast.walk(node):
                if not isinstance(part, ast.Call) or _name(part.func) not in RESPONSES:
                    continue
                if any(isinstance(n, ast.Name) and n.id == node.name for n in ast.walk(part)):
                    found.append(f"{path}:{part.lineno} unsafe exception in response")
        elif isinstance(node, ast.Raise) and node.exc and node.cause is None:
            if isinstance(node.exc, ast.Call) and any(
                isinstance(arg, ast.Call) and _name(arg.func) == "str" for arg in node.exc.args
            ):
                found.append(f"{path}:{node.lineno} preserve exception cause")
        elif isinstance(node, ast.Call) and _name(node.func) in RESPONSES:
            if any(isinstance(n, ast.Name) and n.id in {"exc", "error"} for n in ast.walk(node)):
                if any(isinstance(n, ast.Call) and _name(n.func) == "clean_error" for n in ast.walk(node)):
                    found.append(f"{path}:{node.lineno} unsafe exception in response")
    return sorted(set(found))


if __name__ == "__main__":
    errors = [item for path in sorted(Path("proxy").rglob("*.py")) for item in violations(path)]
    for error in errors:
        print(error)
    raise SystemExit(bool(errors))

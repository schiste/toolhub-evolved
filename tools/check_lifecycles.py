# SPDX-License-Identifier: GPL-3.0-or-later
"""Reject lifecycle flag clusters and unguarded digest state assignments."""

import ast
import re
from pathlib import Path

FLAG = re.compile(
    r"(?:(?:is|has|was)_?)?(?:pending|processing|processed|failed|completed|running|done|"
    r"cancelled|canceled|active|expired|approved|rejected|loading|success|error|submitting)$",
    re.I,
)
# Filter on the cheap boolean syntax first. Only the AST decides violations.
CANDIDATE = re.compile(r"\b(\w+)\s*(?::\s*(?:Mapped\[)?bool\b|=\s*(?:False|True)\b)")
DIGEST = {"digest_delivery.py", "digests.py"}


def violations(path):
    text = path.read_text(encoding="utf-8")
    if path.name not in DIGEST and len({name for name in CANDIDATE.findall(text) if FLAG.fullmatch(name)}) < 3:
        return []
    errors = []

    def report(node, message):
        errors.append(f"{path}:{node.lineno} {message}")

    def scope(root):
        flags = {}
        pending = list(ast.iter_child_nodes(root))
        while pending:
            node = pending.pop()
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                scope(node)
                continue
            pending.extend(ast.iter_child_nodes(node))
            if isinstance(node, ast.arg):
                if node.annotation and ast.unparse(node.annotation) == "bool" and FLAG.fullmatch(node.arg):
                    flags[node.arg] = node
                continue
            if not isinstance(node, (ast.Assign, ast.AnnAssign)):
                continue
            typed = isinstance(node, ast.AnnAssign) and ast.unparse(node.annotation) in {"bool", "Mapped[bool]"}
            literal = isinstance(node.value, ast.Constant)
            for target in node.targets if isinstance(node, ast.Assign) else [node.target]:
                if isinstance(target, ast.Attribute):
                    if path.name in DIGEST and target.attr == "status" and literal:
                        report(node, "route digest events through the transition policy")
                    name = target.attr
                elif isinstance(target, ast.Name):
                    name = target.id
                else:
                    continue
                if FLAG.fullmatch(name) and (typed or (literal and isinstance(node.value.value, bool))):
                    flags[name] = node
        if len(flags) >= 3:
            report(min(flags.values(), key=lambda n: n.lineno), "lifecycle flags: " + ", ".join(sorted(flags)))

    scope(ast.parse(text))
    return sorted(errors)


if __name__ == "__main__":
    findings = [error for path in sorted(Path("proxy").rglob("*.py")) for error in violations(path)]
    for finding in findings:
        print(finding)
    raise SystemExit(bool(findings))

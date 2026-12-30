# SPDX-License-Identifier: GPL-3.0-or-later
"""Detect new in-route copies of shared directory and scoring policy."""

import ast
import re
from pathlib import Path

CANDIDATE = re.compile(r"def\s+_?(?:positive(?:_arg)?|choice(?:_arg)?|page_url|score_grade|bounded_score)\s*\(")


def violations(path):
    source = path.read_text(encoding="utf-8")
    if not CANDIDATE.search(source):
        return
    for node in ast.walk(ast.parse(source)):
        if not isinstance(node, ast.FunctionDef) or not CANDIDATE.match(f"def {node.name}("):
            continue
        if node.name.lstrip("_") in {"score_grade", "bounded_score"}:
            owner = "scoring"
        elif path.stem.startswith("v1_"):
            owner = "directory_query"
        else:
            continue
        if path.stem != owner:
            yield f"{path}:{node.lineno} use {owner} for {node.name}"


if __name__ == "__main__":
    findings = [issue for path in sorted(Path("proxy/backend").glob("*.py")) for issue in violations(path)]
    for finding in findings:
        print(finding)
    raise SystemExit(bool(findings))

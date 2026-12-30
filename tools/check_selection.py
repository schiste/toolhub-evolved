# SPDX-License-Identifier: GPL-3.0-or-later
"""Centralize signing key resolution and private and published report selection."""

import ast
import re
from collections.abc import Iterator
from pathlib import Path


_KEY = re.compile(r"select\s*\(\s*ToolAuthorKey\b")
_PRIVATE = re.compile(r"\.get\s*\(\s*SourceAnalysisReport\b|\.get_report\s*\(")
_ORDER = re.compile(r"SourceAnalysisReport\s*\.reviewed_at")


def selection_violations(path: Path) -> Iterator[str]:
    """Only parse files with a potential policy bypass outside the policy owner."""
    source = path.read_text(encoding="utf-8")
    if not (
        (
            "ToolAuthorKey" in source
            and path.stem not in {"author_repository", "user_repository"}
            and _KEY.search(source)
        )
        or ("SourceAnalysisReport" in source and path.stem != "report_selection" and _ORDER.search(source))
        or (("SourceAnalysisReport" in source or "get_report" in source) and _PRIVATE.search(source))
    ):
        return
    for node in ast.walk(ast.parse(source)):
        if not isinstance(node, ast.Call):
            continue
        method = node.func
        if (
            getattr(method, "attr", None) not in {"desc", "max", "get", "get_report"}
            and getattr(method, "id", None) != "select"
        ):
            continue
        name = ast.unparse(method)
        first = ast.unparse(node.args[0]) if node.args and isinstance(node.args[0], (ast.Name, ast.Call)) else ""
        if name == "select" and first == "ToolAuthorKey" and path.stem not in {"author_repository", "user_repository"}:
            yield f"{path}:{node.lineno} resolve signing keys in author_repository"
        if path.stem != "report_selection" and name == "SourceAnalysisReport.reviewed_at.desc":
            yield f"{path}:{node.lineno} use report_selection for approved report ordering"
        if (
            path.stem != "report_selection"
            and name == "func.max"
            and first.startswith("func.coalesce(SourceAnalysisReport.reviewed_at,")
        ):
            yield f"{path}:{node.lineno} use report_selection for approved report freshness"
        if (name.endswith(".get") and first == "SourceAnalysisReport") or name == "tool_evidence_repository.get_report":
            yield f"{path}:{node.lineno} load the private report with its owner predicate"


if __name__ == "__main__":
    errors = []
    for module in sorted(Path("proxy/backend").glob("*.py")):
        errors.extend(selection_violations(module))
    if errors:
        raise SystemExit("\n".join(errors))

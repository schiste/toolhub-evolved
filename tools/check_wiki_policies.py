# SPDX-License-Identifier: GPL-3.0-or-later
"""Detect inline wiki persistence and duplicated public relationship evidence selection."""

import ast
from collections.abc import Iterator
from pathlib import Path


def wiki_violations(path: Path) -> Iterator[str]:
    """Run on backend modules. Leave private history and unrelated source policies alone."""
    if path.stem not in {
        "gadget_toolinfo",
        "userscript_toolinfo",
        "userscript_creation_dates",
        "gadget_creation_dates",
        "people_index",
    }:
        return
    tree = ast.parse(path.read_text(encoding="utf-8"))
    for fn in tree.body:
        if not isinstance(fn, ast.FunctionDef):
            continue
        nodes = list(ast.walk(fn))
        if path.stem.endswith("_toolinfo") and any(
            isinstance(n, ast.Name) and n.id == "CanonicalToolCache" for n in nodes
        ):
            yield f"{path}:{fn.lineno} use wiki_tool_store for source-owned canonical writes"
        if (
            path.stem.endswith("_creation_dates")
            and fn.name == "record"
            and any(isinstance(n, ast.While) for n in nodes)
        ):
            yield f"{path}:{fn.lineno} use wiki_origin_batches for monotonic origin traversal"
        if path.stem == "people_index" and any(
            isinstance(n, ast.Call)
            and isinstance(n.func, ast.Attribute)
            and n.func.attr == "in_"
            and ast.unparse(n.func.value) == "ToolRelationshipEvidence.relationship_type"
            and any(isinstance(arg, ast.Name) and arg.id == "PUBLIC_ROLES" for arg in n.args)
            for n in nodes
        ):
            yield f"{path}:{fn.lineno} use people_read for current public relationship evidence"


if __name__ == "__main__":
    errors = [message for path in sorted(Path("proxy/backend").glob("*.py")) for message in wiki_violations(path)]
    if errors:
        raise SystemExit("\n".join(errors))

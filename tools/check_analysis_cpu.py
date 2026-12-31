# SPDX-License-Identifier: GPL-3.0-or-later
"""Catch repeated source and user-script analysis in the audited hot paths."""

import ast
from collections.abc import Iterator
from pathlib import Path

if __package__:
    from .check_job_queries import repeated_expressions
else:
    from check_job_queries import repeated_expressions

MODULES = ("source_analyzer", "userscripts", "userscript_directory", "userscript_projection")


def _calls(node: ast.AST) -> Iterator[ast.Call]:
    return (child for child in ast.walk(node) if isinstance(child, ast.Call))


def _name(call: ast.Call) -> str:
    return getattr(call.func, "id", None) or getattr(call.func, "attr", "")


def violations(path: Path) -> Iterator[str]:
    source = path.read_bytes()
    lines = source.splitlines()
    for fn in ast.parse(source).body:
        if not isinstance(fn, ast.FunctionDef):
            continue
        if path.stem == "source_analyzer" and fn.name.startswith("_scan_"):
            # Most scanners have no manifest lookups. Skip traversing their loops.
            if fn.name != "_scan_oauth_scopes" and not any(
                b"_line_for_text" in line or b"_lines_for_texts" in line
                for line in lines[fn.lineno - 1 : fn.end_lineno]
            ):
                continue
            repeated = {call for part in repeated_expressions(fn) for call in _calls(part)}
            for call in sorted(repeated, key=lambda node: node.lineno):
                if _name(call) in {"_line_for_text", "_lines_for_texts"}:
                    yield f"{path}:{call.lineno} index manifest evidence outside dependency loops"
                if fn.name == "_scan_oauth_scopes" and ast.unparse(call.func) in {"re.search", "re.compile"}:
                    yield f"{path}:{call.lineno} match the fixed scope vocabulary once per line"
        elif path.stem == "userscripts" and fn.name == "analyze":
            passes = {"classify", "fingerprint", "sketch", "script_imports", "strip_comments"}
            if sum(_name(call) in passes for call in _calls(fn)) > 1:
                yield f"{path}:{fn.lineno} strip comments only once per page"
        elif path.stem == "userscript_directory" and fn.name == "_fold_near_copies":
            if any(_name(call) == "similarity" for call in _calls(fn)):
                yield f"{path}:{fn.lineno} compare decoded sketches in the fold"
        elif path.stem == "userscript_directory" and fn.name in {"by_tier", "tiers_from_ranking"}:
            if any(_name(call) == "tier_of" for call in _calls(fn)):
                yield f"{path}:{fn.lineno} use the ranked demand count for each tier"
        elif path.stem == "userscript_projection" and fn.name == "project":
            if sum(_name(call) in {"rank_by_demand", "by_tier"} for call in _calls(fn)) > 1:
                yield f"{path}:{fn.lineno} rank origins once for scores and tiers"


if __name__ == "__main__":
    errors = [error for name in MODULES for error in violations(Path("proxy/backend") / f"{name}.py")]
    if errors:
        raise SystemExit("\n".join(errors))

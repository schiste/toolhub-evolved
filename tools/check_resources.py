# SPDX-License-Identifier: GPL-3.0-or-later
"""Catch resources acquired outside the supported ownership patterns."""

import ast
import re
from pathlib import Path

SITES = re.compile(
    r"\b(?:mkstemp|fdopen|submit|requests\s*\.\s*Session|open|NamedTemporaryFile|_store_file|def\s+advisory_lock|close_sessions)\s*\(|\bstream\s*="
)


def _calls(node):
    return [child for child in ast.walk(node) if isinstance(child, ast.Call)]


def violations(path):
    source = path.read_text(encoding="utf-8")
    if not SITES.search(source):
        return []
    tree = ast.parse(source)
    errors = []
    managed = {item.context_expr for item in ast.walk(tree) if isinstance(item, ast.withitem)}
    managed.update(
        call.args[0] for call in _calls(tree) if getattr(call.func, "attr", "") == "enter_context" and call.args
    )
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            name = getattr(node.func, "attr", "")
            is_stream = any(
                keyword.arg == "stream" and isinstance(keyword.value, ast.Constant) and keyword.value.value is True
                for keyword in node.keywords
            )
            if node not in managed and (
                getattr(node.func, "id", None) == "open"
                or name == "NamedTemporaryFile"
                or (name == "open" and getattr(node.func.value, "id", None) != "os")
            ):
                errors.append(f"{path}:{node.lineno} use a context manager for file ownership")
            if node not in managed and name == "Session" and getattr(node.func.value, "id", None) == "requests":
                # These existing owners manage thread pools or close in finally.
                if path.name not in {"outbound.py", "inference_enrichment.py", "repository_enrichment.py"}:
                    errors.append(f"{path}:{node.lineno} use managed_session for an owned pool")
            if is_stream and node not in managed and path.name != "cache_prewarm.py":
                errors.append(f"{path}:{node.lineno} release the streamed response in a context manager")
            if name == "submit" and getattr(node.func.value, "id", "") == "_EXECUTOR":
                errors.append(f"{path}:{node.lineno} use submit_refresh to release dropped reservations")
            if name in {"fdopen", "mkstemp"}:
                errors.append(f"{path}:{node.lineno} use an owned file stream")
        if not isinstance(node, ast.FunctionDef):
            continue
        if node.name == "advisory_lock" and any(getattr(c.func, "attr", "") == "connect" for c in _calls(node)):
            if not any(
                isinstance(block, ast.Try)
                and any(
                    isinstance(stmt, ast.Expr) and ast.unparse(stmt) == "connection.close()" for stmt in block.finalbody
                )
                and len(block.finalbody) == 1
                for block in ast.walk(node)
            ):
                errors.append(f"{path}:{node.lineno} guarantee advisory connection closure even on cleanup errors")
        if node.name == "close_sessions" and not any(getattr(c.func, "id", "") == "ExitStack" for c in _calls(node)):
            errors.append(f"{path}:{node.lineno} drain all session closers even when one fails")
        if path.name == "tool_assets.py":
            calls = {getattr(c.func, "id", ""): c.lineno for c in _calls(node)}
            if "_store_file" in calls and calls["_store_file"] < calls.get("_current_asset", node.end_lineno):
                errors.append(f"{path}:{node.lineno} recheck the asset source before publication")
    return errors


if __name__ == "__main__":
    findings = [error for path in sorted(Path("proxy").rglob("*.py")) for error in violations(path)]
    for finding in findings:
        print(finding)
    raise SystemExit(bool(findings))

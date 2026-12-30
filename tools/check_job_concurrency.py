# SPDX-License-Identifier: GPL-3.0-or-later
"""Admission of shared jobs and serialization of overlapping cache and moderation writes."""

import ast
from collections.abc import Iterator
from pathlib import Path

CACHE = {"api_cache.py", "recent_owners.py", "list_revisions.py"}
TARGETS = CACHE | {
    "tool_repository.py",
    "moderation_repository.py",
    "repository_scan.py",
    "userscript_sweep.py",
    "toolinfo_discovery.py",
}


def violations(path: Path) -> Iterator[str]:
    tree = ast.parse(path.read_text(encoding="utf-8"))
    if path.name == "repository_scan.py":
        yield from repository_scan_violations(path, tree)
    if path.name == "toolinfo_discovery.py":
        for detail in discovery_violations(tree):
            yield f"{path}:{detail}"
    if path.name == "userscript_sweep.py":
        for detail in sweep_violations(tree):
            yield f"{path}:{detail}"
    for fn in tree.body:
        if not isinstance(fn, ast.FunctionDef):
            continue
        calls = [node for node in ast.walk(fn) if isinstance(node, ast.Call)]
        for node in calls:
            name = getattr(node.func, "attr", "")
            if path.name in CACHE and name == "merge":
                yield f"{path}:{node.lineno} use an atomic upsert"
            if (
                fn.name in {"moderation_row", "refresh", "mark_failure", "_mark_failure"}
                and name == "get"
                and ast.unparse(node.func) in {"s.get", "session.get"}
                and not any(k.arg == "with_for_update" and ast.unparse(k.value) == "True" for k in node.keywords)
            ):
                yield f"{path}:{node.lineno} lock before updating"
        if fn.name in {"set_thanks", "set_health_target"} and not any(
            ast.unparse(c.func) == "lock_user"
            and c.lineno
            < min(
                (n.lineno for n in calls if ast.unparse(n.func) in {"viewer_thanks", "creator_health_target"}),
                default=0,
            )
            for c in calls
        ):
            yield f"{path}:{fn.lineno} lock the owner before finding or creating"
        if fn.name == "maybe_poll_recent_changes" and not any(
            isinstance(block, ast.With)
            and any(
                isinstance(item.context_expr, ast.Call) and ast.unparse(item.context_expr.func) == "mutation_lease.hold"
                for item in block.items
            )
            and any(isinstance(n, ast.Call) and ast.unparse(n.func) == "_poll_recent" for n in ast.walk(block))
            for block in ast.walk(fn)
        ):
            yield f"{path}:{fn.lineno} serialize recent changes polling"


def repository_scan_violations(path, tree):
    """Check that the shared scanner owns the named tool while it scans and records failures."""
    if path.name != "repository_scan.py":
        return
    guarded = set()
    for node in ast.walk(tree):
        if not isinstance(node, ast.With):
            continue
        for item in node.items:
            call = item.context_expr
            if not isinstance(call, ast.Call) or ast.unparse(call.func) != "mutation_lease.hold":
                continue
            if len(call.args) != 2 or ast.unparse(call.args[1]) != "{_scan_resource(name)}":
                continue
            guarded.update(part for body in node.body for part in ast.walk(body) if isinstance(part, ast.Call))
    for fn in tree.body:
        if not isinstance(fn, ast.FunctionDef):
            continue
        for call in ast.walk(fn):
            if not isinstance(call, ast.Call) or not isinstance(call.func, ast.Name):
                continue
            effect = call.func.id
            if effect == "scan_tool" or (effect == "_save_failure" and fn.name == "_scan_one"):
                if call not in guarded or not call.args or ast.unparse(call.args[0]) != "name":
                    yield f"{path}:{call.lineno} hold a per-tool lease around {effect}"


def sweep_violations(tree: ast.Module) -> Iterator[str]:
    """Check userscript_sweep.py's wiki admission and fenced batch commits."""

    def call_name(node: ast.AST) -> str:
        return node.func.id if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) else ""

    def protected(scope: ast.FunctionDef, guard: str) -> set[ast.AST]:
        argument = "wiki" if guard == "wiki_lock" else "expected"
        return {
            child
            for block in ast.walk(scope)
            if isinstance(block, ast.With)
            and any(
                isinstance(item.context_expr, ast.Call)
                and call_name(item.context_expr) == guard
                and item.context_expr.args
                and isinstance(item.context_expr.args[0], ast.Name)
                and item.context_expr.args[0].id == argument
                for item in block.items
            )
            for statement in block.body
            for child in ast.walk(statement)
        }

    for fn in (item for item in tree.body if isinstance(item, ast.FunctionDef)):
        if fn.name in {"run", "sweep", "watch"}:
            admitted = protected(fn, "wiki_lock")
            if not admitted or any(isinstance(node, ast.Return) and node not in admitted for node in ast.walk(fn)):
                yield f"{fn.lineno} hold wiki_lock around {fn.name}"
        if fn.name in {"ingest", "_sweep_window", "_watch", "watch"}:
            fenced = protected(fn, "write_window")
            for node in ast.walk(fn):
                if (
                    isinstance(node, ast.Call)
                    and call_name(node) in {"store_page", "resolve_targets", "_record_totals", "_mark_missing"}
                    and node not in fenced
                ):
                    yield f"{node.lineno} fence {call_name(node)} in write_window"
                if (
                    isinstance(node, ast.Call)
                    and call_name(node) == "ingest"
                    and not any(kw.arg == "expected" and isinstance(kw.value, ast.Name) for kw in node.keywords)
                ):
                    yield f"{node.lineno} pass the census snapshot to ingest"


def discovery_violations(tree: ast.Module) -> Iterator[str]:
    """Background probes may publish only against the exact row seen before I/O."""
    for fn in tree.body:
        if not isinstance(fn, ast.FunctionDef):
            continue
        calls = [node for node in ast.walk(fn) if isinstance(node, ast.Call)]
        names = {getattr(call.func, "id", None) for call in calls}
        if fn.name in {"upsert_pending", "upsert_no_url", "upsert_result"} and "_locked_candidate" not in names:
            yield f"{fn.lineno} insert or lock discovery candidate by unique name"
        if fn.name in {"refresh_known_discoveries", "_seed_claims"}:
            for call in calls:
                if getattr(call.func, "id", None) in {"upsert_result", "upsert_pending"}:
                    yield f"{call.lineno} compare discovery snapshot after external reads"
        if fn.name == "_publish_result" and "_lock_if_current" not in names:
            yield f"{fn.lineno} match the queued discovery before publishing"
        if fn.name == "_lock_if_current":
            fields = {node.attr for node in ast.walk(fn) if isinstance(node, ast.Attribute)}
            if not {"tool_url", "id", "status", "checked_at", "expires_at", "where", "rowcount"} <= fields:
                yield f"{fn.lineno} require an atomic comparison of the discovery snapshot"


if __name__ == "__main__":
    errors = [e for path in sorted(Path("proxy").rglob("*.py")) if path.name in TARGETS for e in violations(path)]
    for error in errors:
        print(error)
    raise SystemExit(bool(errors))

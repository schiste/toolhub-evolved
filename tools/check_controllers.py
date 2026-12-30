# SPDX-License-Identifier: GPL-3.0-or-later
"""Reject ORM operations in transport modules, including nested callbacks."""

import ast
from pathlib import Path

PERSISTENCE = {"write_fallbacks", "write_removals", "write_persistence", "userscript_coverage", "catalog_schema"}
CLIENTS = {"requests", "httpx", "boto3", "urllib.request"}
NETWORK = {
    "get",
    "post",
    "put",
    "patch",
    "delete",
    "request",
    "send",
    "urlopen",
    "client",
    "resource",
    "Client",
    "Session",
    "AsyncClient",
}
TRANSPORT = {"oauth", "security", "mcp_server"}
SQL = {"select", "insert", "update", "delete", "text", "and_", "or_", "func"}
OPERATIONS = {"execute", "scalars", "scalar", "get", "query", "add", "add_all", "delete", "merge", "bulk_save_objects"}


def violations(path: Path) -> list[str]:
    tree = ast.parse(path.read_bytes(), filename=str(path))
    sessions = {"session", "s"}
    constructors = set(SQL)
    clients = set(CLIENTS)
    for node in ast.walk(tree):
        if isinstance(node, ast.withitem) and isinstance(node.optional_vars, ast.Name):
            call = node.context_expr
            if isinstance(call, ast.Call) and getattr(call.func, "attr", "") == "session_scope":
                sessions.add(node.optional_vars.id)
        elif isinstance(node, ast.arg) and getattr(node.annotation, "id", "") == "Session":
            sessions.add(node.arg)
        elif isinstance(node, ast.Import):
            clients.update(a.asname or a.name for a in node.names if a.name in CLIENTS)
        elif isinstance(node, ast.ImportFrom) and node.module in CLIENTS:
            constructors.update(a.asname or a.name for a in node.names if a.name in NETWORK)
        elif isinstance(node, ast.ImportFrom) and node.module == "sqlalchemy":
            constructors.update(a.asname or a.name for a in node.names if a.name in SQL)

        elif isinstance(node, ast.ImportFrom) and node.module == "backend.models":
            constructors.update(a.asname or a.name for a in node.names if a.name[0].isupper())

    errors = []
    if path.stem in PERSISTENCE or path.stem.endswith(("_policy", "_repository")):
        policy = path.stem.endswith("_policy")
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                imports = [a.name for a in node.names]
            elif isinstance(node, ast.ImportFrom):
                base = ".".join(filter(None, ["backend" if node.level else "", node.module]))
                imports = [f"{base}.{a.name}" for a in node.names]
            else:
                continue
            for name in imports:
                if (
                    name.split(".")[0] in {"flask", "werkzeug"}
                    or name.startswith("backend.v1")
                    or (path.stem == "catalog_schema" and name.startswith("backend.catalog_read"))
                    or (
                        policy
                        and (
                            name.split(".")[0] in CLIENTS
                            or name in {"sqlalchemy", "backend.models", "backend.db"}
                            or name.startswith(("backend.models.", "backend.db.", "sqlalchemy."))
                        )
                    )
                ):
                    errors.append(f"{path}:{node.lineno}: invalid layer dependency {name}")
        return errors
    for func in tree.body:
        if path.stem == "v1" and isinstance(func, ast.FunctionDef) and func.name == "healthz":
            continue
        for node in ast.walk(func):
            if not isinstance(node, ast.Call):
                continue
            target = node.func
            if isinstance(target, ast.Name) and target.id in constructors:
                operation = target.id
            elif isinstance(target, ast.Attribute):
                owner = getattr(target.value, "id", "")
                if owner in sessions and target.attr in OPERATIONS:
                    if target.attr == "get" and node.args and isinstance(node.args[0], ast.Constant):
                        continue  # Flask session, keyed by string
                elif not (
                    owner == "func"
                    or (owner in {"sqlalchemy", "sa"} and target.attr in SQL)
                    or (target.attr in NETWORK and ast.unparse(target.value) in clients)
                ):
                    continue
                operation = ast.unparse(target)
            else:
                continue
            errors.append(f"{path}:{node.lineno}: move {operation} behind a resource interface")
    return sorted(errors)


if __name__ == "__main__":
    findings = [
        error
        for p in sorted(Path("proxy/backend").glob("*.py"))
        if p.stem.startswith("v1") or p.stem in TRANSPORT | PERSISTENCE or p.stem.endswith(("_policy", "_repository"))
        for error in violations(p)
    ]
    if findings:
        raise SystemExit("\n".join(findings))

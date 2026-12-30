# SPDX-License-Identifier: GPL-3.0-or-later
"""Ensure consent and proof outcomes stay on their shared policy paths."""

import ast
from collections.abc import Iterator
from pathlib import Path


def consent_violations(path: Path, tree: ast.Module) -> Iterator[str]:
    """Protect the eligibility predicate and the transaction that records proof attempts."""
    requirements = {
        "digest_delivery.py": {
            "_queue_deliveries_once": {"_eligible_for"},
            "_locked_recipient": {"_eligible_for", "channel", "user_id", "wiki_domain", "confirmed_at"},
            "_eligible_for": {"active", "confirmed_at", "period_end", "cadence", "language_code"},
        },
        "v1_account_links.py": {
            "account_link_challenge_create": {"_run_proof"},
            "account_link_challenge_verify": {"_run_proof"},
            "_run_proof": {"_user_or_response", "json_object", "session_scope", "session_user"},
        },
    }.get(path.name, {})
    for node in tree.body:
        if not isinstance(node, ast.FunctionDef) or node.name not in requirements:
            continue
        names = {child.attr for child in ast.walk(node) if isinstance(child, ast.Attribute)}
        names.update(
            child.func.id
            for child in ast.walk(node)
            if isinstance(child, ast.Call) and isinstance(child.func, ast.Name)
        )
        missing = requirements[node.name] - names
        if missing:
            yield f"{path}:{node.lineno}: {node.name} requires {', '.join(sorted(missing))}"
        if node.name == "_run_proof" and not any(
            isinstance(child, ast.With) and any(isinstance(stmt, ast.Try) for stmt in child.body)
            for child in ast.walk(node)
        ):
            yield f"{path}:{node.lineno}: handle rejected proofs inside the transaction to retain attempts"


if __name__ == "__main__":

    def check() -> bool:
        valid = True
        for filename in ("v1_account_links.py", "digest_delivery.py"):
            path = Path("proxy/backend") / filename
            for error in consent_violations(path, ast.parse(path.read_bytes())):
                print(error)
                valid = False
        return valid

    raise SystemExit(int(not check()))

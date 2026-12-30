# SPDX-License-Identifier: GPL-3.0-or-later
"""Reject per-row SQL in the batched people and account projections."""

import ast
from pathlib import Path

TARGETS = {
    "people_index.py": {"refresh_activity_summaries", "_activity_inputs"},
    "people_reconcile.py": {"_candidate_account_groups", "_record_account_binding_conflicts"},
    "maintainer_index.py": {"sync_author_claim_edges", "_assign_claim_users"},
    "source_attestations.py": {
        "refresh_tool_names",
        "refresh_catalog_anchor",
        "refresh_source_ids",
        "_identities_by_person",
    },
    "wikimedia_user_reconciliation.py": {"_wikimedia_people"},
    "account_linking.py": {"link_state", "_toolforge_accounts"},
    "profile_repository.py": {"toolforge_accounts"},
}
# Source decisions and writes must see changes made by earlier iterations.
ORDERED = {"_resolve_attestation", "_record_conflict", "_refresh_bindings"}


def _query(call: ast.Call) -> bool:
    method = call.func
    return (
        isinstance(method, ast.Attribute)
        and method.attr in {"execute", "get", "query", "scalar", "scalars"}
        and isinstance(method.value, ast.Name)
        and method.value.id in {"s", "session"}
    )


class LoopReads(ast.NodeVisitor):
    """Check repeated expressions, excluding an outer iterable evaluated once."""

    def __init__(self, path: Path, helpers: set[str]) -> None:
        self.path = path
        self.helpers = helpers
        self.errors: list[str] = []
        self.depth = 0

    def visit_For(self, node: ast.For) -> None:
        self.visit(node.iter)
        # query_batches bounds each SELECT. Loops inside a batch still count.
        batched = isinstance(node.iter, ast.Call) and ast.unparse(node.iter.func) in {
            "query_batches",
            "people_index.query_batches",
        }
        self.depth += int(not batched)
        for statement in node.body:
            self.visit(statement)
        self.depth -= int(not batched)
        for statement in node.orelse:
            self.visit(statement)

    def visit_While(self, node: ast.While) -> None:
        self.depth += 1
        self.generic_visit(node)
        self.depth -= 1

    def visit_ListComp(self, node: ast.ListComp | ast.SetComp | ast.DictComp | ast.GeneratorExp) -> None:
        first, *rest = node.generators
        self.visit(first.iter)
        self.depth += 1
        for child in (*first.ifs, *rest):
            self.visit(child)
        if isinstance(node, ast.DictComp):
            self.visit(node.key)
            self.visit(node.value)
        else:
            self.visit(node.elt)
        self.depth -= 1

    visit_DictComp = visit_SetComp = visit_GeneratorExp = visit_ListComp

    def visit_Call(self, node: ast.Call) -> None:
        if self.depth and (_query(node) or isinstance(node.func, ast.Name) and node.func.id in self.helpers):
            self.errors.append(f"{self.path}:{node.lineno} batch {ast.unparse(node.func)} outside the per-item loop")
        self.generic_visit(node)


def violations(path: Path) -> list[str]:
    tree = ast.parse(path.read_text(encoding="utf-8"))
    functions = [node for node in tree.body if isinstance(node, ast.FunctionDef)]
    helpers = {fn.name for fn in functions if any(_query(n) for n in ast.walk(fn) if isinstance(n, ast.Call))}
    checker = LoopReads(path, helpers - ORDERED if path.name == "source_attestations.py" else helpers)
    for fn in functions:
        if fn.name in TARGETS[path.name]:
            checker.visit(fn)
    return checker.errors


if __name__ == "__main__":
    findings = [error for name in TARGETS for error in violations(Path("proxy/backend") / name)]
    for finding in findings:
        print(finding)
    raise SystemExit(bool(findings))

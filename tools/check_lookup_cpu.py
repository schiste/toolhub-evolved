# SPDX-License-Identifier: GPL-3.0-or-later
"""Reject per-row reconstruction of batch lookups."""
import ast
from pathlib import Path

TARGETS = {
    "people_reconcile": "_registry_label_batch",
    "public_identity": "tool_names_from_member_dns",
    "catalog_projection": "_replace_facets",
    "wiki_replica": "resolve",
}


def violations(source, target):
    for fn in ast.parse(source).body:
        if not isinstance(fn, ast.FunctionDef) or fn.name != target:
            continue
        for loop in ast.walk(fn):
            if not isinstance(loop, (ast.For, ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)):
                continue
            for node in ast.walk(loop):
                if isinstance(node, ast.Call):
                    call = ast.unparse(node.func)
                    if call.endswith("public_identity_ids") or call in {"set", "re.search"}:
                        yield node.lineno, call
                    if call == "provenance.get" and isinstance(loop, ast.ListComp):
                        yield node.lineno, call
                if isinstance(node, ast.comprehension) and ast.unparse(node.iter) == "names":
                    yield node.iter.lineno, "repeated membership scan"


if __name__ == "__main__":
    failed = False
    for name, target in TARGETS.items():
        path = Path("proxy/backend") / f"{name}.py"
        for line, issue in sorted(set(violations(path.read_text(), target))):
            print(f"{path}:{line}: {issue}")
            failed = True
    raise SystemExit(int(failed))

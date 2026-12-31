# SPDX-License-Identifier: GPL-3.0-or-later
"""Keep graph scoring bounded and cached responses ready for conditional reads."""

import ast
from pathlib import Path


def violations(source):
    for fn in ast.parse(source).body:
        if not isinstance(fn, ast.FunctionDef):
            continue
        for node in ast.walk(fn):
            if not isinstance(node, ast.Call):
                continue
            call = ast.unparse(node.func)
            if fn.name in {"v1_graph", "v1_home"} and call.endswith(".public_json_response"):
                yield node.lineno, "serve prepared bytes with their validator"
            if fn.name == "_cosine" and call in {"math.sqrt", "_norm"}:
                yield node.lineno, "compute norms once per graph"
            if fn.name in {"_knn_edges", "_sparse_knn_edges", "_neighbors"} and (
                call.endswith(".sort") or (call == "sorted" and ast.unparse(node.args[0]) != "edge_map.items()")
            ):
                yield node.lineno, "use bounded selection for neighbor candidates"
            if fn.name == "_knn_edges" and call == "_cosine" and len(node.args) < 4:
                yield node.lineno, "pass precomputed vector lengths"
            if fn.name == "_tool_names" and call == "seen.append":
                yield node.lineno, "index names instead of scanning a list"


if __name__ == "__main__":
    failed = False
    for name in ("graph_payload", "home_payload", "v1"):
        path = Path("proxy/backend") / f"{name}.py"
        for line, issue in violations(path.read_text()):
            print(f"{path}:{line}: {issue}")
            failed = True
    raise SystemExit(int(failed))

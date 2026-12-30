# SPDX-License-Identifier: GPL-3.0-or-later
"""Reject runtime import cycles, including delayed imports in proxy functions."""

import ast
from importlib.util import resolve_name
from pathlib import Path


class Imports(ast.NodeVisitor):
    def __init__(self, package: str, modules: set[str]):
        self.package = package
        self.modules = modules
        self.edges: dict[str, int] = {}

    def generic_visit(self, node: ast.AST) -> None:
        # Imports are statements. Skip all expression subtrees.
        for child in ast.iter_child_nodes(node):
            if isinstance(child, (ast.stmt, ast.excepthandler, ast.match_case)):
                self.visit(child)

    def visit_If(self, node: ast.If) -> None:
        test = node.test
        if (isinstance(test, ast.Name) and test.id == "TYPE_CHECKING") or (
            isinstance(test, ast.Attribute)
            and test.attr == "TYPE_CHECKING"
            and isinstance(test.value, ast.Name)
            and test.value.id == "typing"
        ):
            for statement in node.orelse:
                self.visit(statement)
        else:
            self.generic_visit(node)

    def visit_Import(self, node: ast.Import) -> None:
        for alias in node.names:
            if alias.name in self.modules:
                self.edges.setdefault(alias.name, node.lineno)

    def visit_ImportFrom(self, node: ast.ImportFrom) -> None:
        base = resolve_name("." * node.level + (node.module or ""), self.package)
        for alias in node.names:
            child = f"{base}.{alias.name}"
            target = child if child in self.modules else base
            if target in self.modules:
                self.edges.setdefault(target, node.lineno)


def violations(root: Path) -> list[str]:
    files = {
        ".".join(path.relative_to(root).with_suffix("").parts).removesuffix(".__init__"): path
        for path in sorted(root.rglob("*.py"))
    }
    modules = set(files)
    graph = {}
    for name, path in files.items():
        visitor = Imports(name if path.name == "__init__.py" else name.rpartition(".")[0], modules)
        visitor.visit(ast.parse(path.read_bytes(), filename=str(path)))
        graph[name] = visitor.edges

    done: set[str] = set()
    stack: list[str] = []
    errors = []

    def visit(name: str) -> None:
        if name in stack:
            cycle = stack[stack.index(name) :] + [name]
            locations = [f"{files[a]}:{graph[a][b]}" for a, b in zip(cycle, cycle[1:])]
            errors.append("import cycle: " + " -> ".join([*locations, name]))
        elif name not in done:
            stack.append(name)
            for target in graph[name]:
                visit(target)
            stack.pop()
            done.add(name)

    for name in graph:
        visit(name)
    return errors


if __name__ == "__main__":
    findings = violations(Path("proxy"))
    if findings:
        raise SystemExit("\n".join(findings))

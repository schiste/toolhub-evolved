# SPDX-License-Identifier: GPL-3.0-or-later
"""Check unreferenced module definitions and direct runtime dependencies before pytest."""

import ast
import re
from collections import Counter
from pathlib import Path
from string import ascii_letters, digits

from vulture import Vulture

# Split ASCII identifiers in C instead of matching millions of words in Python.
IDENTIFIERS = bytes(i if chr(i) in ascii_letters + digits + "_" else 32 for i in range(256))
DEFINITION = re.compile(rb"^(?:class|(?:async )?def) (\w+)", re.M)
IMPORT = re.compile(rb"^\s*(?:from|import) (\w+)", re.M)
# Skip registered Flask views before paying for an AST traversal.
REGISTERED = re.compile(
    rb"^@(?:\w+\.(?:route|get|post)\(|app\.(?:before|after)_request)[^\n]*\n"
    rb"(?:@[^\n]*\n)*(?:async )?def (\w+)",
    re.M,
)


def eager_directory_imports(node):
    """Walk module initialization, including try blocks, but skip deferred bodies."""
    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
        return
    if isinstance(node, (ast.Import, ast.ImportFrom)):
        modules = [alias.name for alias in node.names]
        if isinstance(node, ast.ImportFrom) and node.module:
            modules.append(node.module)
        if any(name.split(".")[0] == "ldap3" or "ldap_client" in name.split(".") for name in modules):
            yield node.lineno
    for child in ast.iter_child_nodes(node):
        yield from eager_directory_imports(child)


def check():
    sources = {path: path.read_bytes() for path in Path("proxy").rglob("*.py")}
    # Count identifiers once, including string lookups and test callers. Only
    # parse files with a candidate. Same-name symbols can mask a dead export.
    names = Counter()
    for root in ("tests", "tools"):
        for path in Path(root).rglob("*.py"):
            if path == Path("tools/check_dead_python.py"):
                continue
            names.update(path.read_bytes().translate(IDENTIFIERS).split())
    imports = set()
    for path, source in sources.items():
        if path != Path("proxy/backend/ldap_client.py") and b"ldap" in source:
            for line in eager_directory_imports(ast.parse(source)):
                yield f"{path}:{line}: defer LDAP imports until a directory operation"

        imports.update(IMPORT.findall(source))
        names.update(source.translate(IDENTIFIERS).split())

    for path, source in sources.items():
        candidates = {name.decode() for name in DEFINITION.findall(source) if names[name] == 1}
        candidates.difference_update(name.decode() for name in REGISTERED.findall(source))
        if path == Path("proxy/backend/models.py"):
            candidates.discard("ToolHealthCheck")  # Registered through Base metadata.
        if not candidates:
            continue
        scanner = Vulture(ignore_decorators=["@*.route", "@*.get", "@*.post"])
        scanner.scan(source.decode(), filename=str(path))
        for item in scanner.get_unused_code():
            if item.typ not in {"function", "class"} or item.name not in candidates:
                continue
            yield f"{path}:{item.first_lineno}: unused {item.typ} {item.name}"

    quality = Path("tools/python-quality-requirements.txt")
    dev_packages = {name.lower() for name in re.findall(r"^([\w.-]+)==", quality.read_text(), re.M)}
    requirements = Path("proxy/requirements.txt")
    for number, line in enumerate(requirements.read_text().splitlines(), 1):
        match = re.match(r"[\w.-]+", line.strip())
        if match:
            package = match.group().lower()
            if package in dev_packages:
                yield f"{requirements}:{number}: quality dependency in runtime requirements: {package}"
            module = {"pyyaml": "yaml"}.get(package, package.replace("-", "_"))
            if module.encode() not in imports:
                yield f"{requirements}:{number}: unused dependency {package}"


if __name__ == "__main__":
    findings = list(check())
    for finding in findings:
        print(finding)
    raise SystemExit(int(bool(findings)))

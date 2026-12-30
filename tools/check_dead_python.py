# SPDX-License-Identifier: GPL-3.0-or-later
"""Check unreferenced module definitions and direct runtime dependencies before pytest."""

import ast
import re
from collections import Counter
from pathlib import Path
from string import ascii_letters, digits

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


# Restrict the quick index to top-level names. Verify candidates against the
# syntax tree before reporting them, so examples in docstrings never count.
CONSTANT = re.compile(rb"^([A-Z_][A-Z_0-9]*)[ \t]*(?::[^=\n]+)?=(?!=)", re.M)
COMPATIBILITY = {
    ("backend.facet_names", b"PUBLIC_TO_STORAGE"),  # Legacy public alias.
    ("backend.v1", b"AUTHOR_NAME_PROVIDER"),  # Legacy provider injection point.
}


IMPORT_LINES = re.compile(rb"^[ \t]*((?:from[ \t]+[\w.]+[ \t]+)?import[ \t]+(?:\([^)]*\)|[^\n]+))", re.M)
DYNAMIC = re.compile(rb"""\bcompat\.value\(["'](\w+)["']""")
# Only strip unambiguous single-line comments. A quote after a hash could
# close a string literal, so leave that line for the conservative name index.
COMMENTS = re.compile(rb'#[^"\'\n]*(?=\n|$)|"""[\s\S]*?"""|\'\'\'[\s\S]*?\'\'\'')


def qualified(source, qualifier, name):
    key = qualifier + b"." + name
    return key in source and re.search(rb"\b" + re.escape(key) + rb"\b", source) is not None


def imported_constants(source, module, names):
    """Parse import statements only for ambiguous or aliased references."""
    package, _, stem = module.rpartition(".")
    for line in IMPORT_LINES.findall(source):
        try:
            statement = ast.parse(line).body[0]
        except SyntaxError:
            # Leave unusual continued imports for manual review.
            yield from names
            return
        if isinstance(statement, ast.ImportFrom):
            if statement.module == module or (statement.level and statement.module == stem):
                for alias in statement.names:
                    if alias.name == "*":
                        yield from names
                        return
                    yield alias.name.encode()
            if statement.module not in {package, None}:
                continue
        for alias in statement.names:
            if alias.name == module or (isinstance(statement, ast.ImportFrom) and alias.name == stem):
                qualifier = (alias.asname or alias.name).encode()
                yield from (name for name in names if qualified(source, qualifier, name))


def unused_constants(sources, counts=None):
    """Resolve top-level candidates against their own module and consumers."""
    if counts is None:
        counts = index_names(sources)
    registered = {
        name
        for path, source in sources.items()
        if path.parts[0] == "proxy" and b"compat.value(" in source
        for name in DYNAMIC.findall(COMMENTS.sub(b" ", source))
    }
    for path, source in sorted(sources.items()):
        if path.parts[0] != "proxy":
            continue
        module = ".".join(path.with_suffix("").parts[1:])
        local = counts[path]
        names = {name for name in CONSTANT.findall(source) if local[name] <= 1 and (module, name) not in COMPATIBILITY}
        if module == "backend.v1":
            names -= registered
        if not names:
            continue
        stem = path.stem.encode()
        for consumer, identifiers in counts.items():
            if consumer == path or stem not in identifiers:
                continue
            possible = names.intersection(identifiers.keys())
            if not possible:
                continue
            code = COMMENTS.sub(b" ", sources[consumer])
            names -= {
                name
                for name in possible
                if qualified(code, stem, name) or b'"' + name + b'"' in code or b"'" + name + b"'" in code
            }
            if possible & names:
                names.difference_update(imported_constants(code, module, possible & names))
            if not names:
                break
        if names:
            # The fast index drops triple-quoted strings, including f-string
            # expressions. Check actual attributes before reporting a deletion.
            for consumer, raw in sources.items():
                if consumer != path and stem in raw and any(name in raw for name in names):
                    names.difference_update(attribute_reads(raw, module))
                if not names:
                    break
            if names:
                yield from confirm_constants(path, source, names)


def attribute_reads(source, module):
    """Resolve qualified reads including aliases and whitespace around dots."""
    tree = ast.parse(source)
    package, _, stem = module.rpartition(".")
    qualifiers = {stem, module}
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            qualifiers.update(alias.asname for alias in node.names if alias.name == module and alias.asname)
        elif isinstance(node, ast.ImportFrom) and node.module in {package, None}:
            qualifiers.update(alias.asname for alias in node.names if alias.name == stem and alias.asname)
    for node in ast.walk(tree):
        if isinstance(node, ast.Attribute) and isinstance(node.ctx, ast.Load) and ast.unparse(node.value) in qualifiers:
            yield node.attr.encode()


def confirm_constants(path, source, names):
    tree = ast.parse(source)
    pending = {name.decode() for name in names}
    # Recheck possible reads in formatted string expressions before reporting.
    if any(source.count(name) > 1 for name in names):
        pending.difference_update(
            node.id for node in ast.walk(tree) if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Load)
        )
    for node in tree.body:
        if isinstance(node, (ast.Assign, ast.AnnAssign)):
            for target in node.targets if isinstance(node, ast.Assign) else [node.target]:
                if isinstance(target, ast.Name) and target.id in pending:
                    yield f"{path}:{target.lineno}: unused constant {target.id}"


def index_names(sources):
    return {
        path: Counter(COMMENTS.sub(b" ", source).translate(IDENTIFIERS).split()) for path, source in sources.items()
    }


OPTIONAL_MODULE = re.compile(rb"\b(?:ldap3|ldap_client|yaml|snapshot_yaml)\b")


def eager_imports(node):
    """Scan module and class bodies, including optional imports under try."""
    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
        return
    if isinstance(node, (ast.Import, ast.ImportFrom)):
        modules = [alias.name for alias in node.names]
        if isinstance(node, ast.ImportFrom) and node.module:
            modules.append(node.module)
        for module in modules:
            if {"ldap3", "ldap_client", "yaml", "snapshot_yaml"}.intersection(module.split(".")):
                yield node.lineno, module
                break
    for child in ast.iter_child_nodes(node):
        # Imports are statements. Skip expression trees and annotations.
        if isinstance(child, (ast.stmt, ast.ExceptHandler, ast.match_case)):
            yield from eager_imports(child)


def check_dependencies(sources):
    imports = set()
    for path, source in sources.items():
        if path.parts[0] != "proxy":
            continue
        imports.update(IMPORT.findall(source))
        if path not in {Path("proxy/backend/ldap_client.py"), Path("proxy/backend/snapshot_yaml.py")} and (
            (b"ldap" in source or b"yaml" in source) and OPTIONAL_MODULE.search(source)
        ):
            for line, module in eager_imports(ast.parse(source)):
                yield f"{path}:{line}: defer {module} until first use"
    requirements = Path("proxy/requirements.txt")
    quality = Path("tools/python-quality-requirements.txt")
    dev = {
        name.lower().replace("_", "-")
        for name in re.findall(r"^([\w.-]+)==", quality.read_text() if quality.exists() else "", re.M)
    }
    for number, line in enumerate(requirements.read_text().splitlines(), 1):
        match = re.match(r"[\w.-]+", line.strip())
        if match:
            package = match.group().lower()
            if package.replace("_", "-") in dev:
                yield f"{requirements}:{number}: quality dependency in runtime requirements: {package}"
            module = {"pyyaml": "yaml"}.get(package, package.replace("-", "_"))
            if module.encode() not in imports:
                yield f"{requirements}:{number}: unused dependency {package}"


def environment_reads(sources):
    """Keep process configuration out of service modules."""
    for path, source in sources.items():
        if Path("proxy") not in path.parents or path in {
            Path("proxy/backend/config.py"),
            Path("proxy/backend/job_config.py"),
        }:
            continue
        if not re.search(rb"\b(?:environ|getenv)\b|from\s+os\s+import\s*\*", source):
            continue
        nodes = list(ast.walk(ast.parse(source)))
        names = {"os"} | {
            alias.asname or alias.name
            for node in nodes
            if isinstance(node, ast.Import)
            for alias in node.names
            if alias.name == "os"
        }
        for node in nodes:
            if isinstance(node, ast.ImportFrom) and node.module == "os":
                if any(alias.name in {"environ", "getenv", "*"} for alias in node.names):
                    yield f"{path}:{node.lineno}: use backend.config"
            if (
                isinstance(node, ast.Attribute)
                and node.attr in {"environ", "getenv"}
                and isinstance(node.value, ast.Name)
                and node.value.id in names
            ):
                yield f"{path}:{node.lineno}: use backend.config"


def unchecked_replies(sources):
    """External JSON is unknown until decoded. Never promise a shape by annotation."""
    for path, source in sources.items():
        if path.parts[0] != "proxy" or not re.search(rb"(?:\.\s*json|return[\s(]+(?:json_boundary|cache_json)\s*\.\s*decode)\s*\(", source):
            continue
        tree = ast.parse(source)
        parents = {child: node for node in ast.walk(tree) for child in ast.iter_child_nodes(node)}
        for node in ast.walk(tree):
            if not isinstance(node, ast.Return) or not isinstance(node.value, ast.Call):
                continue
            method = node.value.func
            if not isinstance(method, ast.Attribute):
                continue
            boundary = (
                method.attr == "decode" and isinstance(method.value, ast.Name)
                and method.value.id in {"json_boundary", "cache_json"}
            )
            if method.attr != "json" and not boundary:
                continue
            scope = parents[node]
            while not isinstance(scope, (ast.FunctionDef, ast.AsyncFunctionDef)):
                scope = parents[scope]
            if not isinstance(scope.returns, ast.Name) or scope.returns.id != "object":
                yield f"{path}:{node.lineno}: validate decoded JSON or return untrusted object"


def raw_json_accesses(sources):
    """Keep JSON parsing behind one object-typed boundary, including in jobs."""
    decoders = {"load", "loads", "JSONDecoder"}
    for path, source in sources.items():
        if path.parts[0] != "proxy" or path == Path("proxy/backend/json_boundary.py"):
            continue
        if b"json" not in source or not re.search(rb"\b(?:loads?|JSONDecoder)\s*\(|from\s+json\b", source):
            continue
        nodes = list(ast.walk(ast.parse(source)))
        modules = {"json"}
        functions = set()
        for node in nodes:
            if isinstance(node, ast.Import):
                modules.update(alias.asname or "json" for alias in node.names if alias.name == "json")
            elif isinstance(node, ast.ImportFrom) and node.module in {"json", "json.decoder"}:
                for alias in node.names:
                    if alias.name == "*":
                        functions.update(decoders)
                    elif alias.name in decoders:
                        functions.add(alias.asname or alias.name)
        for node in nodes:
            if not isinstance(node, ast.Call):
                continue
            fn = node.func
            if (isinstance(fn, ast.Name) and fn.id in functions) or (
                isinstance(fn, ast.Attribute) and fn.attr in decoders
                and isinstance(fn.value, ast.Name) and fn.value.id in modules
            ):
                yield f"{path}:{node.lineno}: decode JSON with backend.json_boundary or backend.cache_json"


def unchecked_writes(sources):
    """JSON booleans must be parsed, not inferred from arbitrary truthy values."""
    for module in ("v1_write", "write_lifecycle", "v1_common"):
        path = Path("proxy/backend") / f"{module}.py"
        if path not in sources:
            continue
        tree = ast.parse(sources[path])
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call) or not isinstance(node.func, ast.Name):
                continue
            if node.func.id != "bool" or not node.args:
                continue
            value = node.args[0]
            if isinstance(value, ast.Call) and isinstance(value.func, ast.Attribute) and value.func.attr == "get" and value.args:
                key = value.args[0]
            elif isinstance(value, ast.Subscript):
                key = value.slice
            else:
                continue
            if isinstance(key, ast.Constant) and key.value in {"experimental", "deprecated"}:
                yield f"{path}:{node.lineno}: parse the {key.value} flag before writing"


def unchecked_ingress(sources):
    """Report unchecked HTTP and cache boundaries and typing suppressions."""
    yield from raw_json_accesses(sources)
    yield from unchecked_replies(sources)
    yield from unchecked_writes(sources)
    for path, source in sources.items():
        if path.parts[0] != "proxy":
            continue
        view = path.name.startswith("v1") and b"get_json" in source
        dynamic = b"Any" in source
        if not view and not dynamic and not re.search(rb"#\s*type:\s*ignore", source):
            continue
        tree = ast.parse(source, type_comments=True)
        if dynamic:
            for node in ast.walk(tree):
                imported = isinstance(node, ast.ImportFrom) and node.module in {"typing", "typing_extensions"}
                if (imported and any(alias.name == "Any" for alias in node.names)) or (
                    isinstance(node, ast.Attribute) and node.attr == "Any"
                ):
                    yield f"{path}:{node.lineno}: narrow dynamic data instead of using Any"
        for ignored in tree.type_ignores:
            yield f"{path}:{ignored.lineno}: replace suppressed type with narrowing"
        if view:
            for node in ast.walk(tree):
                if isinstance(node, ast.Attribute) and node.attr == "get_json":
                    if isinstance(node.value, ast.Name) and node.value.id == "request":
                        yield f"{path}:{node.lineno}: use the typed request body reader"


class NormalizationChecks(ast.NodeVisitor):
    """Check only known normalizers of literal fields within one function."""

    def __init__(self, path):
        self.path = path
        self.findings = []
        self.roots = set()
        self.cleaned = {}

    def visit_FunctionDef(self, node):
        outer = self.roots, self.cleaned
        self.roots, self.cleaned = set(), {}
        self.generic_visit(node)
        self.roots, self.cleaned = outer

    visit_AsyncFunctionDef = visit_FunctionDef

    def visit_Assign(self, node):
        self.generic_visit(node)
        if isinstance(node.value, ast.Call) and ast.unparse(node.value.func) == "tomllib.loads":
            self.roots.update(target.id for target in node.targets if isinstance(target, ast.Name))

    def visit_Name(self, node):
        if not isinstance(node.ctx, ast.Load):
            self.roots.discard(node.id)
            self.cleaned.pop(node.id, None)

    def visit_Subscript(self, node):
        if not isinstance(node.ctx, ast.Load) and isinstance(node.value, ast.Name):
            self.cleaned.pop(node.value.id, None)
        self.generic_visit(node)

    def visit_Call(self, node):
        self.generic_visit(node)
        if not isinstance(node.func, ast.Name) or not node.args:
            return
        arg = node.args[0]
        if node.func.id == "isinstance" and isinstance(arg, ast.Name) and arg.id in self.roots:
            if len(node.args) == 2 and isinstance(node.args[1], ast.Name) and node.args[1].id == "dict":
                self.findings.append(f"{self.path}:{node.lineno}: tomllib.loads already returns a dict")
        if node.func.id not in {"_clean", "clean_int", "_health_number"}:
            return
        if node.func.id == "_health_number" and isinstance(arg, ast.BoolOp) and isinstance(arg.op, ast.Or):
            self.findings.append(f"{self.path}:{node.lineno}: require a health component without a silent fallback")
            return
        if not (
            isinstance(arg, ast.Call)
            and isinstance(arg.func, ast.Attribute)
            and arg.func.attr == "get"
            and isinstance(arg.func.value, ast.Name)
            and arg.args
            and isinstance(arg.args[0], ast.Constant)
        ):
            return
        row = arg.func.value.id
        first = self.cleaned.setdefault(row, {}).setdefault(ast.unparse(node), node.lineno)
        if first != node.lineno:
            field = arg.args[0].value
            self.findings.append(f"{self.path}:{node.lineno}: normalize {row}.{field} once (first at line {first})")


NORMALIZED_FIELD = re.compile(rb"""\b(?:_clean|clean_int)\s*\(\s*(\w+)\.get\s*\(\s*["'](\w+)["']""")


def redundant_normalization(sources):
    """Prefilter before parsing to keep the runtime gate cheap."""
    for path, source in sorted(sources.items()):
        if path.parts[0] != "proxy":
            continue
        if b"tomllib" not in source and b"_health_number" not in source:
            if b"_clean" not in source and b"clean_int" not in source:
                continue
            fields = NORMALIZED_FIELD.findall(source)
            if len(set(fields)) == len(fields):
                continue
        visitor = NormalizationChecks(path)
        visitor.visit(ast.parse(source))
        yield from visitor.findings


def check(*, dependencies_only=False):
    roots = ("proxy",) if dependencies_only else ("proxy", "tools", "tests")
    sources = {
        path: path.read_bytes()
        for root in roots
        for path in Path(root).rglob("*.py")
        if path != Path("tools/check_dead_python.py")
    }
    yield from check_dependencies(sources)
    if dependencies_only:
        return
    yield from environment_reads(sources)
    yield from redundant_normalization(sources)
    yield from unchecked_ingress(sources)
    counts = index_names(sources)
    yield from unused_constants(sources, counts)
    names = Counter()
    runtime = Counter()
    for path, local in counts.items():
        names.update(local)
        if path.parts[0] != "tests":
            runtime.update(local)
    for path, source in sources.items():
        if path.parts[0] != "proxy":
            continue
        candidates = {name.decode() for name in DEFINITION.findall(source) if names[name] == 1}
        # Public helpers can have external consumers. For private functions
        # only tests are insufficient evidence of a runtime caller.
        test_only = {
            name.decode()
            for name in DEFINITION.findall(source)
            if name.startswith(b"_") and runtime[name] == 1 and names[name] > 1
        }
        if test_only:
            for node in ast.parse(source).body:
                if (
                    isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
                    and node.name in test_only
                    and not node.decorator_list
                    and source.count(node.name.encode()) == 1
                ):
                    yield f"{path}:{node.lineno}: test-only private function {node.name}"
        candidates.difference_update(name.decode() for name in REGISTERED.findall(source))
        if path == Path("proxy/backend/models.py"):
            candidates.discard("ToolHealthCheck")  # Registered through Base metadata.
        if not candidates:
            continue
        # The broker runs tooling tests in a pytest-only environment. Load
        # Vulture only for candidate definitions that need it.
        from vulture import Vulture

        scanner = Vulture(ignore_decorators=["@*.route", "@*.get", "@*.post"])
        scanner.scan(source.decode(), filename=str(path))
        for item in scanner.get_unused_code():
            if item.typ not in {"function", "class"} or item.name not in candidates:
                continue
            yield f"{path}:{item.first_lineno}: unused {item.typ} {item.name}"


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dependencies-only", action="store_true", help="Run the startup and dependency gate alone")
    parser.add_argument("--configuration-only", action="store_true", help="Check service environment access alone")
    parser.add_argument("--ingress-only", action="store_true", help="Check HTTP and cache boundaries alone")
    parser.add_argument("--normalization-only", action="store_true", help="Check redundant normalizers alone")
    args = parser.parse_args()
    if args.normalization_only:
        findings = list(redundant_normalization({path: path.read_bytes() for path in Path("proxy").rglob("*.py")}))
    elif args.ingress_only:
        findings = list(unchecked_ingress({path: path.read_bytes() for path in Path("proxy").rglob("*.py")}))
    elif args.configuration_only:
        findings = list(environment_reads({path: path.read_bytes() for path in Path("proxy").rglob("*.py")}))
    else:
        findings = list(check(dependencies_only=args.dependencies_only))
    for finding in findings:
        print(finding)
    raise SystemExit(int(bool(findings)))

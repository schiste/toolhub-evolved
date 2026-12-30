# SPDX-License-Identifier: GPL-3.0-or-later
"""Ensure new and retried official writes follow the same publication policy."""

import ast
from collections.abc import Iterator
from pathlib import Path


def publication_violations(path: Path, tree: ast.Module) -> Iterator[str]:
    """Check policy ownership within watched modules, including nested callbacks."""
    for call in ast.walk(tree):
        if isinstance(call, ast.Call) and getattr(call.func, "id", None) == "WriteHandlers":
            for node in ast.walk(call):
                if isinstance(node, ast.Lambda) and isinstance(node.body, ast.Constant) and node.body.value is True:
                    yield f"{path}:{node.lineno} require the fallback permission policy"
    rules = {
        "v1_write.py": {
            "_write_list_core": {"_publish_list", "_clean_list_write_payload"},
            "write_list_retry": {"_publish_list", "_clean_list_write_payload"},
            "write_favorite_add": {"_publish_favorite"},
            "write_favorite_retry": {"_publish_favorite"},
            "write_crawler_url_add": {"_publish_crawler_url", "url_validation_message"},
            "write_crawler_url_retry": {"_publish_crawler_url", "url_validation_message"},
            "write_tool_retry": {"_compact_annotation_payload", "clean_tool_record"},
            "write_annotations_update": {"_compact_annotation_payload"},
            "_matching_toolinfo_item": {"matching_toolinfo_item"},
        },
        "v1_common.py": {"clean_tool_record": {"url_validation_message", "bounded_strings"}},
        "v1_overlay.py": {"_put_crawler_urls": {"url_validation_message", "tool_flag"}},
        "toolinfo_control.py": {"matching_item": {"matching_toolinfo_item"}},
        "toolinfo_discovery.py": {"_matching_record": {"matching_toolinfo_item"}},
    }.get(path.name, {})
    for node in tree.body:
        if not isinstance(node, ast.FunctionDef) or node.name not in rules:
            continue
        required = rules[node.name]
        called = {
            call.func.id if isinstance(call.func, ast.Name) else call.func.attr
            for call in ast.walk(node)
            if isinstance(call, ast.Call) and isinstance(call.func, ast.Name | ast.Attribute)
        }
        for helper in sorted(required - called):
            yield f"{path}:{node.lineno}: {node.name} must use shared {helper}"
        if "_execute_official_first" in called and any(name.startswith("_publish_") for name in required):
            yield f"{path}:{node.lineno}: move outcome handling into the resource publisher"


if __name__ == "__main__":
    failed = False
    for source in sorted(Path("proxy/backend").glob("*.py")):
        if source.name in {
            "v1_write.py",
            "v1_overlay.py",
            "v1_common.py",
            "toolinfo_control.py",
            "toolinfo_discovery.py",
        }:
            for finding in publication_violations(source, ast.parse(source.read_bytes())):
                failed = True
                print(finding)
    raise SystemExit(int(failed))

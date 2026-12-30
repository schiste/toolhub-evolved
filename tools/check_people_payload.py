# SPDX-License-Identifier: GPL-3.0-or-later
"""Reject unprojected people reads, unused sensitive data and unbounded profile pages."""

import ast
from pathlib import Path

# Only read projections. The same modules also resolve identities and mutate evidence.
READERS = {
    "account_directory.py": {"_person_links", "_accounts", "_sync_state", "search_accounts", "account_detail"},
    "account_linking.py": {"_toolforge_accounts", "link_state"},
    "people_directory.py": {"_directory_relationship_summaries", "search_people_directory"},
    "people_index.py": {
        "public_profiles_for_wiki_usernames",
        "resolve_legacy_handle",
        "public_people_summary",
        "person_detail",
        "search_unresolved_attributions",
    },
    "people_read.py": {
        "current_public_evidence",
        "_current_candidate_attributions",
        "_candidate_evidence",
        "person_candidates",
        "_identifiers_by_person",
        "public_people",
        "public_profiles",
        "public_activities",
        "public_relationships",
    },
    "profile_repository.py": {"person_relationships", "canonical_records", "owned_scripts", "script_records"},
    "user_repository.py": {
        "official_writes_enabled",
        "linked_person",
        "activity_summary",
        "export_keys",
        "subscriptions",
        "claim_evidence",
    },
}
PRIVATE = {
    "ToolhubToken.access_token",
    "ToolhubToken.refresh_token",
    "Person.canonical_key",
    "PersonAccountBinding.evidence",
    "ToolRelationshipEvidence.evidence_payload",
    "UnresolvedAttributionEvidence.evidence_payload",
    "CanonicalToolCache.card_record",
    "CatalogToolProjection.search_text",
}


def _chain(call: ast.Call, parents: dict[ast.AST, ast.AST]) -> list[ast.Call]:
    """Follow just the methods chained onto this SELECT, never an adjacent query."""
    result = []
    node: ast.AST = call
    while isinstance(attr := parents.get(node), ast.Attribute) and isinstance(outer := parents.get(attr), ast.Call):
        result.append(outer)
        node = outer
    return result


def _projected(chain: list[ast.Call]) -> set[str]:
    return {
        column.value.id
        for method in chain
        if isinstance(method.func, ast.Attribute) and method.func.attr == "options"
        for option in method.args
        if isinstance(option, ast.Call) and ast.unparse(option.func).split(".")[-1] == "load_only"
        if any(
            kw.arg == "raiseload" and isinstance(kw.value, ast.Constant) and kw.value.value is True
            for kw in option.keywords
        )
        for column in option.args
        if isinstance(column, ast.Attribute) and isinstance(column.value, ast.Name)
    }


def violations(path: Path) -> list[str]:
    errors: list[str] = []
    tree = ast.parse(path.read_text(encoding="utf-8"))
    for fn in tree.body:
        if not isinstance(fn, ast.FunctionDef) or fn.name not in READERS[path.name]:
            continue
        parents = {child: node for node in ast.walk(fn) for child in ast.iter_child_nodes(node)}
        paged = False
        for node in ast.walk(fn):
            if isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name):
                if (field := ast.unparse(node)) in PRIVATE:
                    errors.append(f"{path}:{node.lineno} omit {field} from {fn.name}")
            if not isinstance(node, ast.Call):
                continue
            method = getattr(node.func, "attr", getattr(node.func, "id", ""))
            if method == "order_by" and node.args:
                paged |= {"offset", "limit"} <= {
                    item.func.attr for item in _chain(node, parents) if isinstance(item.func, ast.Attribute)
                }
            if method not in {"select", "query", "get"}:
                continue
            for arg in node.args[:1] if method == "get" else node.args:
                if (
                    isinstance(arg, ast.Name)
                    and arg.id[0].isupper()
                    and arg.id not in _projected(_chain(node, parents))
                ):
                    errors.append(f"{path}:{node.lineno} project {arg.id} columns in {fn.name}")
        if fn.name == "person_detail" and not paged:
            errors.append(f"{path}:{fn.lineno} require an ordered SQL limit and offset for profile tools")
    return errors


if __name__ == "__main__":
    findings = [error for name in READERS for error in violations(Path("proxy/backend") / name)]
    for finding in findings:
        print(finding)
    raise SystemExit(bool(findings))

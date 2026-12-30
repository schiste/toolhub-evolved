# SPDX-License-Identifier: GPL-3.0-or-later
"""Run narrowly scoped tool and maintainer enrichment for one Toolhub user/tool."""

from __future__ import annotations

import argparse
import json
import sys
from typing import TypedDict
from urllib.parse import quote

from sqlalchemy import func, select

from backend import (
    db,
    job_runner,
    maintainer_index,
    people_index,
    toolhub,
    toolinfo_discovery,
    toolinfo_sources,
)
from backend.author_claims import (
    AuthorNameProvider,
    ToolforgeMaintainerProvider,
    claim_payload,
)
from backend.models import PersonActivitySummary, ToolAuthorClaim, ToolPersonRelationship, User


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--username", required=True, help="Existing Toolhub username to enrich, case-insensitive.")
    parser.add_argument("--tool-name", required=True, help="Exact official Toolhub tool name to enrich.")
    parser.add_argument(
        "--toolforge-name",
        required=True,
        help="Exact Toolforge service name used for maintainer proof.",
    )
    parser.add_argument("--pretty", action="store_true", help="Pretty-print JSON output.")
    return parser


def _configure_database() -> None:
    db.configure(job_runner.database_url())
    db.init_schema()


def _existing_user(username: str) -> User:
    with db.session_scope() as s:
        user = s.execute(select(User).where(func.lower(User.username) == username.casefold())).scalar_one_or_none()
        if user is None:
            msg = f"Refusing to run scoped enrichment: user {username!r} does not exist."
            raise RuntimeError(msg)
        return User(
            id=user.id,
            wm_sub=user.wm_sub,
            username=user.username,
            person_id=user.person_id,
            role=user.role,
            registered_at=user.registered_at,
        )


def _official_tool(tool_name: str) -> dict[str, object]:
    payload = toolhub.public_api_get(f"/api/tools/{quote(tool_name, safe='')}/")
    if not isinstance(payload, dict) or payload.get("name") != tool_name:
        msg = f"Refusing to run scoped enrichment: official tool {tool_name!r} was not found."
        raise RuntimeError(msg)
    return payload


class _Candidate(TypedDict):
    tool: dict[str, object]
    matchedAuthorNames: list[str]
    claimAuthorNames: list[str]
    searchTerms: list[str]
    evidenceUrl: str
    evidencePayload: dict[str, object]


def _candidate(tool: dict[str, object], *, toolforge_name: str, username: str) -> dict[str, _Candidate]:
    tool_name = str(tool.get("name") or "").strip()
    # Toolforge membership proves the operator account, not the canonical
    # display author stored on the Toolhub record.
    author_names = [username]
    provider = ToolforgeMaintainerProvider()
    return {
        tool_name: {
            "tool": tool,
            "matchedAuthorNames": author_names,
            "claimAuthorNames": author_names,
            "searchTerms": [f"toolforge:{toolforge_name}"],
            "evidenceUrl": provider.evidence_url(toolforge_name),
            "evidencePayload": {
                "toolforgeToolName": toolforge_name,
                "discoveryMethod": "scoped_operator_enrichment",
            },
        }
    }


def _record_scoped_claims(user: User, tool_name: str, entry: _Candidate) -> list[dict[str, object]]:
    author_provider = AuthorNameProvider()
    toolforge_provider = ToolforgeMaintainerProvider()
    author_names = entry["matchedAuthorNames"]
    with db.session_scope() as s:
        stored_user = s.get(User, user.id)
        if stored_user is None:
            msg = f"Refusing to run scoped enrichment: user id {user.id!r} disappeared."
            raise RuntimeError(msg)
        author_provider.record(
            s,
            stored_user,
            tool_name=tool_name,
            author_names=author_names,
            evidence_url=entry["evidenceUrl"],
            evidence_payload=entry["evidencePayload"],
        )
        toolforge_provider.verify(
            s,
            stored_user,
            tool_name=tool_name,
            author_names=author_names,
            toolhub_tool=entry["tool"],
        )
        rows = list(
            s.execute(
                select(ToolAuthorClaim).where(
                    ToolAuthorClaim.tool_name == tool_name,
                    ToolAuthorClaim.user_id == stored_user.id,
                )
            ).scalars()
        )
        return [claim_payload(row) for row in rows]


def _public_maintainer_summary(tool_name: str, tool: dict[str, object]) -> dict[str, object]:
    with db.session_scope() as s:
        metadata_edges = maintainer_index.replace_toolhub_metadata_edges(s, tool_name, tool)
        claim_edges = maintainer_index.sync_author_claim_edges(s, tool_names=[tool_name])
        # Only people holding a public role need a summary; the other edge
        # types (catalog actors) are filtered out again inside
        # refresh_activity_summaries, so gathering them here just buys a
        # round trip and a lock on their summary row. One platform person
        # carries a catalog-actor edge on most of the catalog, which made
        # this the widest fan-in in the enrichment path. People who *lost* a
        # public edge are still refreshed: resolve_tool_relationships
        # collects its affected set from the pre-delete rows.
        person_ids = {
            row[0]
            for row in s.execute(
                select(ToolPersonRelationship.person_id)
                .where(
                    ToolPersonRelationship.tool_name == tool_name,
                    ToolPersonRelationship.relationship_type.in_(people_index.PUBLIC_ROLES),
                )
                .distinct()
            ).all()
        }
        summaries = people_index.refresh_activity_summaries(s, person_ids=person_ids)
        summary = maintainer_index.public_tool_summary(s, tool_name)
        stored_rollups = list(
            s.execute(select(PersonActivitySummary).where(PersonActivitySummary.person_id.in_(person_ids or {-1})))
            .scalars()
            .all()
        )
    return {
        "metadataEdgesRefreshed": len(metadata_edges),
        "claimEdgesRefreshed": len(claim_edges),
        "activitySummariesForPeople": len(summaries),
        "storedActivitySummariesForPeople": len(stored_rollups),
        "maintainerSummary": summary,
    }


def _scoped_claim_count(tool_name: str, user_id: int) -> int:
    with db.session_scope() as s:
        return s.execute(
            select(func.count())
            .select_from(ToolAuthorClaim)
            .where(
                ToolAuthorClaim.tool_name == tool_name,
                ToolAuthorClaim.user_id == user_id,
            )
        ).scalar_one()


def _run(username: str, tool_name: str, toolforge_name: str) -> dict[str, object]:
    _configure_database()
    user = _existing_user(username)
    tool = _official_tool(tool_name)
    candidates = _candidate(tool, toolforge_name=toolforge_name, username=user.username)
    claims = _record_scoped_claims(user, tool_name, candidates[tool_name])
    discoveries_by_tool = toolinfo_discovery.ensure_pending_for_candidates(
        {name: dict(entry) for name, entry in candidates.items()}
    )
    sources_by_tool = toolinfo_sources.sources_for_tools([tool_name])
    maintainer_payload = _public_maintainer_summary(tool_name, tool)
    verified_claims = [claim for claim in claims if claim.get("isVerified")]
    return {
        "scope": {"username": username, "toolName": tool_name, "toolforgeName": toolforge_name},
        "storedUsername": user.username,
        "toolTitle": tool.get("title") or tool.get("name"),
        "resolverCounts": {"verified": 1 if verified_claims else 0, "possible": 0 if verified_claims else 1},
        "toolinfoDiscovery": discoveries_by_tool.get(tool_name),
        "toolinfoSource": sources_by_tool.get(tool_name),
        "claimCountForScopedUserAndTool": _scoped_claim_count(tool_name, user.id),
        **maintainer_payload,
    }


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    payload = _run(args.username, args.tool_name, args.toolforge_name)
    indent = 2 if args.pretty else None
    sys.stdout.write(json.dumps(payload, indent=indent, sort_keys=True) + "\n")
    return 0


if __name__ == "__main__":  # pragma: no cover - operator entrypoint
    raise SystemExit(main())

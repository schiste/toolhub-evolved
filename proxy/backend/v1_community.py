# SPDX-License-Identifier: GPL-3.0-or-later
"""Unified public directory endpoint."""

from flask import Blueprint, Response, jsonify, request

from backend import community_search, db, directory_query, people_index, security
from backend import v1_common as common
from backend.sync import SOURCE_LOCAL, SYNC_EVOLVED_REAL
from backend.v1_policy import HTTP_TOO_MANY

v1_community_bp = Blueprint("v1_community", __name__)
ORDERINGS = {"relevance", "relationship", "recent", "name"}
VERIFICATIONS = {"verified", "unverified", "renewal_needed"}
ACTIVITIES = {"active", "quiet", "unknown"}
MAX_TEXT_LENGTH = 255


@v1_community_bp.route("/v1/community/")
def v1_community() -> Response:
    """Search identities, official accounts, tools, and unresolved labels together."""
    if security.read_rate_limited(request.remote_addr):
        return common.deny(HTTP_TOO_MANY, "rate limit exceeded")
    query = str(request.args.get("q") or "").strip()
    project = str(request.args.get("project") or "").strip()
    if len(query) > MAX_TEXT_LENGTH or len(project) > MAX_TEXT_LENGTH:
        return common.bad("q and project must be 255 characters or fewer")
    try:
        search = community_search.CommunitySearchQuery(
            query=query,
            page=directory_query.positive("page", 1),
            page_size=directory_query.positive("page_size", 24, maximum=100),
            role=directory_query.choice("role", set(people_index.PUBLIC_ROLES)),
            verification=directory_query.choice("verification", VERIFICATIONS),
            activity=directory_query.choice("activity", ACTIVITIES),
            project=project,
            ordering=directory_query.choice("ordering", ORDERINGS, "relevance"),
            contributor=directory_query.choice("contributor", {"observed"}) == "observed",
        )
    except directory_query.InvalidDirectoryQueryError as exc:
        return common.bad(str(exc))
    with db.session_scope() as s:
        payload = community_search.search_community(s, search)
    return jsonify(
        payload
        | {
            "next": directory_query.page_url(payload["nextPage"]),
            "previous": directory_query.page_url(payload["previousPage"]),
            "source": SOURCE_LOCAL,
            "syncStatus": SYNC_EVOLVED_REAL,
            "canonicalAuthority": {"accounts": "toolhub", "catalog": "toolhub", "profiles": "toolhub-evolved"},
        }
    )

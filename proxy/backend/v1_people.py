# SPDX-License-Identifier: GPL-3.0-or-later
"""The /v1/people/* endpoints, split out of backend/v1.py.

URL paths are unchanged; only the Flask endpoint names move under their
own blueprint. Shared policy has an explicit owner, while the compatibility
adapter preserves provider patch points for existing integrations.
"""

from flask import Blueprint, Response, jsonify, request

from backend import (
    db,
    directory_query,
    paging,
    people_index,
    security,
)
from backend import v1_common as common
from backend.sync import (
    SOURCE_LOCAL,
    SYNC_EVOLVED_REAL,
)
from backend.v1_policy import HTTP_TOO_MANY

v1_people_bp = Blueprint("v1_people", __name__)

PEOPLE_ORDERINGS = {"relevance", "relationship", "recent", "name"}
PEOPLE_VERIFICATION_FILTERS = {"verified", "unverified", "renewal_needed"}
PEOPLE_ACTIVITY_FILTERS = {"active", "quiet", "unknown"}
MAX_DIRECTORY_TEXT_LENGTH = 255


@v1_people_bp.route("/v1/people/tools/<name>/")
def v1_tool_people(name: str) -> Response:
    """Read the local people projection for a canonical Toolhub tool."""
    if security.read_rate_limited(request.remote_addr):
        return common.deny(HTTP_TOO_MANY, "rate limit exceeded")
    clean_name = common.clean_name(name)
    if clean_name is None:
        return common.bad("tool name is required")
    with db.session_scope() as s:
        return jsonify(people_index.public_people_summary(s, clean_name))


@v1_people_bp.route("/v1/people/")
def v1_people() -> Response:
    """Search public Evolved people without treating handles as stable ids."""
    if security.read_rate_limited(request.remote_addr):
        return common.deny(HTTP_TOO_MANY, "rate limit exceeded")
    query = str(request.args.get("q") or "").strip()
    project = str(request.args.get("project") or "").strip()
    if len(query) > MAX_DIRECTORY_TEXT_LENGTH:
        return common.bad("q must be 255 characters or fewer")
    if len(project) > MAX_DIRECTORY_TEXT_LENGTH:
        return common.bad("project must be 255 characters or fewer")
    try:
        page = directory_query.positive("page", 1)
        legacy_size = directory_query.positive("limit", 24, maximum=paging.MAX_PAGE_SIZE)
        page_size = directory_query.positive("page_size", legacy_size, maximum=paging.MAX_PAGE_SIZE)
        role = directory_query.choice("role", set(people_index.PUBLIC_ROLES))
        verification = directory_query.choice("verification", PEOPLE_VERIFICATION_FILTERS)
        activity = directory_query.choice("activity", PEOPLE_ACTIVITY_FILTERS)
        ordering = directory_query.choice("ordering", PEOPLE_ORDERINGS, "relevance")
        contributor = directory_query.choice("contributor", {"observed"}) == "observed"
    except directory_query.InvalidDirectoryQueryError as exc:
        return common.bad(str(exc))
    with db.session_scope() as s:
        payload = people_index.search_people_directory(
            s,
            people_index.PeopleDirectoryQuery(
                query=query,
                page=page,
                page_size=page_size,
                role=role,
                verification=verification,
                activity=activity,
                project=project,
                ordering=ordering,
                contributor=contributor,
            ),
        )
    return jsonify(
        payload
        | {
            "next": directory_query.page_url(payload["nextPage"], legacy_limit=True),
            "previous": directory_query.page_url(payload["previousPage"], legacy_limit=True),
            "source": SOURCE_LOCAL,
            "syncStatus": SYNC_EVOLVED_REAL,
            "canonicalAuthority": {"catalog": "toolhub", "profiles": "toolhub-evolved"},
        }
    )


@v1_people_bp.route("/v1/people/attributions/")
def v1_people_attributions() -> Response:
    """Search display-only labels without publishing them as people."""
    if security.read_rate_limited(request.remote_addr):
        return common.deny(HTTP_TOO_MANY, "rate limit exceeded")
    query = str(request.args.get("q") or "").strip()
    project = str(request.args.get("project") or "").strip()
    if len(query) > MAX_DIRECTORY_TEXT_LENGTH:
        return common.bad("q must be 255 characters or fewer")
    if len(project) > MAX_DIRECTORY_TEXT_LENGTH:
        return common.bad("project must be 255 characters or fewer")
    try:
        page = directory_query.positive("page", 1)
        page_size = directory_query.positive("page_size", 10, maximum=100)
        role = directory_query.choice("role", set(people_index.PUBLIC_ROLES))
    except directory_query.InvalidDirectoryQueryError as exc:
        return common.bad(str(exc))
    with db.session_scope() as s:
        payload = people_index.search_unresolved_attributions(
            s,
            people_index.UnresolvedAttributionQuery(
                query=query,
                page=page,
                page_size=page_size,
                role=role,
                project=project,
            ),
        )
    return jsonify(
        payload
        | {
            "next": directory_query.page_url(payload["nextPage"], legacy_limit=True),
            "previous": directory_query.page_url(payload["previousPage"], legacy_limit=True),
            "source": SOURCE_LOCAL,
            "syncStatus": SYNC_EVOLVED_REAL,
            "canonicalAuthority": {"catalog": "toolhub", "profiles": "toolhub-evolved"},
        }
    )


@v1_people_bp.route("/v1/people/resolve/")
def v1_people_resolve() -> Response:
    """Resolve a legacy name route only through one unique exact handle."""
    if security.read_rate_limited(request.remote_addr):
        return common.deny(HTTP_TOO_MANY, "rate limit exceeded")
    handle = str(request.args.get("handle") or "").strip()
    if not handle:
        return common.bad("handle is required")
    attribution_context = str(request.args.get("context") or "").strip() == "attribution"
    with db.session_scope() as s:
        payload = people_index.resolve_legacy_handle(s, handle, attribution_context=attribution_context)
    return jsonify(
        payload
        | {
            "source": SOURCE_LOCAL,
            "syncStatus": SYNC_EVOLVED_REAL,
            "canonicalAuthority": {"catalog": "toolhub", "profiles": "toolhub-evolved"},
        }
    )


@v1_people_bp.route("/v1/people/<person_reference>/")
def v1_person(person_reference: str) -> Response:
    """Return one person by canonical slug or legacy immutable public id."""
    if security.read_rate_limited(request.remote_addr):
        return common.deny(HTTP_TOO_MANY, "rate limit exceeded")
    try:
        tool_page = directory_query.positive("tool_page", 1)
        tool_page_size = directory_query.positive("tool_page_size", 24, maximum=50)
    except directory_query.InvalidDirectoryQueryError as exc:
        return common.bad(str(exc))
    with db.session_scope() as s:
        payload = people_index.person_detail(
            s,
            person_reference,
            people_index.PersonToolPage(page=tool_page, page_size=tool_page_size),
        )
    if payload is None:
        return common.deny(common.HTTP_NOT_FOUND, "person not found")
    tools = payload["tools"]
    if not isinstance(tools, dict):
        message = "Expected a person tool page object"
        raise TypeError(message)
    tools["next"] = directory_query.page_url(tools["nextPage"], person_tools=True)
    tools["previous"] = directory_query.page_url(tools["previousPage"], person_tools=True)
    return jsonify(payload)

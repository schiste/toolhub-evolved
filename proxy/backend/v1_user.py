# SPDX-License-Identifier: GPL-3.0-or-later
"""The /v1/user/* endpoints, split out of backend/v1.py.

URL paths are unchanged; only the Flask endpoint names move under their
own blueprint. Helpers still shared with other families are reached as
`v1.<name>` so there is exactly one binding for each and patching or
reloading backend.v1 keeps working.
"""

from flask import Blueprint, Response, jsonify, session

from backend import (
    authz,
    db,
    login_repository,
    people_index,
    profile_repository,
    user_repository,
)
from backend import v1_common as common
from backend.models import (
    utcnow,
)
from backend.security import current_user_id, login_required, write_guard
from backend.toolinfo_control import (
    challenge_payload,
)

v1_user_bp = Blueprint("v1_user", __name__)


@v1_user_bp.route("/v1/user/")
def v1_user() -> Response:
    """Who am I? Adds the CSRF token the write endpoints require."""
    uid = current_user_id()
    if uid is None:
        return jsonify({"authenticated": False})
    with db.session_scope() as s:
        user = login_repository.session_user(s, uid)
        if user is None:  # pragma: no cover - delete-mid-request race; see _current_policy_user
            session.clear()
            return jsonify({"authenticated": False})
        role = authz.user_role(user)
        official_writes = user_repository.official_writes_enabled(s, uid)
        return jsonify(
            {
                "authenticated": True,
                "username": user.username,
                "csrf": session.get("csrf", ""),
                "officialWrites": official_writes,
                "evolvedRole": role,
                "evolvedRoleLabel": authz.role_label(role),
                "evolvedPermissions": authz.role_permissions(role),
            }
        )


@v1_user_bp.route("/v1/user/export/")
@login_required
def v1_user_export() -> Response:
    """Export the caller's Evolved-owned data; official Toolhub data is not copied."""
    uid = current_user_id()
    assert uid is not None  # noqa: S101 — login_required guarantees this
    user = common.require_policy_or_abort(authz.ACTION_PRIVATE_READ, authz.Resource(owner_user_id=uid))
    username = user.username
    with db.session_scope() as s:
        author_claims = [
            common.claim_payload(row) for row in user_repository.export_claims(s, common.author_claim_owned_by(user))
        ]
        author_keys = [
            common.author_key_payload(row) for row in user_repository.export_keys(s, common.author_key_owned_by(user))
        ]
        ownership_challenges = [challenge_payload(row) for row in user_repository.ownership_challenges(s, uid)]
        source_analysis_reports = [
            common.source_analysis_payload(row) for row in user_repository.source_reports(s, uid)
        ]
        digest_subscriptions = [
            {
                "channel": row.channel,
                "cadence": row.cadence,
                "language": row.language_code,
                "wikiDomain": row.wiki_domain,
                "wikiUsername": row.wiki_username,
                "active": row.active,
                "confirmedAt": common.iso(row.confirmed_at),
                "createdAt": common.iso(row.created_at),
            }
            for row in user_repository.subscriptions(s, uid)
        ]
        person = user_repository.linked_person(s, user.person_id)
        relationship_evidence = [
            {
                "toolName": row.tool_name,
                "relationshipType": row.relationship_type,
                "source": row.source,
                "method": row.method,
                "verificationStatus": row.verification_status,
                "confidence": row.confidence,
                "checkedAt": common.iso(row.checked_at),
                "expiresAt": common.iso(row.expires_at),
            }
            for row in user_repository.claim_evidence(s, person)
        ]
        contribution_activity = people_index.activity_payload(user_repository.activity_summary(s, person))
        profile = profile_repository.profile_for_person(s, person.id) if person is not None else None
    return jsonify(
        {
            "exportedAt": common.iso(utcnow()),
            "user": {"username": username},
            "overlay": common.assemble_overlay(uid),
            "authorClaims": author_claims,
            "authorKeys": author_keys,
            "ownershipChallenges": ownership_challenges,
            "person": {"id": person.public_id, "displayName": person.display_name} if person is not None else None,
            "profile": common.profile_payload(profile, person) if profile is not None and person is not None else None,
            "contributionActivity": contribution_activity,
            "relationshipEvidence": relationship_evidence,
            "sourceAnalysisReports": source_analysis_reports,
            "digestSubscriptions": digest_subscriptions,
        }
    )


@v1_user_bp.route("/v1/user/evolved-data/", methods=["DELETE"])
@write_guard
def v1_user_delete_evolved_data() -> Response:
    """Delete the caller's local Evolved data without touching official Toolhub."""
    uid = current_user_id()
    assert uid is not None  # noqa: S101 — write_guard guarantees this
    user = common.require_policy_or_abort(authz.ACTION_PRIVATE_DELETE, authz.Resource(owner_user_id=uid))
    with db.session_scope() as s:
        person_id = user.person_id
        deleted, affected_tools = user_repository.delete_local_data(
            s,
            uid,
            person_id=person_id,
            author_claim_owner=common.author_claim_owned_by(user),
            author_key_owner=common.author_key_owned_by(user),
        )
        for tool_name in sorted(affected_tools):
            people_index.resolve_tool_relationships(s, tool_name)
        if person_id is not None:
            people_index.refresh_activity_summaries(s, person_ids={person_id})
    return jsonify({"ok": True, "deleted": deleted})

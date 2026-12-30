# SPDX-License-Identifier: GPL-3.0-or-later
"""The /v1/claims/* endpoints, split out of backend/v1.py.

URL paths are unchanged; only the Flask endpoint names move under their
own blueprint. Shared policy has an explicit owner, while the compatibility
adapter preserves provider patch points for existing integrations.
"""

from flask import Blueprint, Response, jsonify

from backend import (
    author_repository,
    authz,
    db,
    maintainer_index,
)
from backend import v1_common as common
from backend import v1_compat as compat
from backend.author_claims import author_names_from_toolinfo
from backend.failure_reporting import report_failure
from backend.models import (
    ToolAuthorClaim,
    User,
    utcnow,
)
from backend.security import current_user_id, write_guard
from backend.sync import (
    AUTHOR_CLAIM_AUTHOR_DISPLAY_NAME,
    AUTHOR_CLAIM_SIGNED_TOOLINFO,
    AUTHOR_CLAIM_TOOLFORGE_MAINTAINER,
    AUTHOR_CLAIM_TOOLHUB_WRITE_ACCESS,
    AUTHOR_CLAIM_TOOLINFO_URL_CONTROL,
    clean_int,
)
from backend.toolinfo_control import (
    CHALLENGE_STATUS_EXPIRED,
    CHALLENGE_STATUS_PENDING,
    challenge_payload,
    fetch_matching_item,
)

v1_claims_bp = Blueprint("v1_claims", __name__)


@v1_claims_bp.route("/v1/claims/<int:claim_id>/verify/", methods=["POST"])
@write_guard
def v1_claim_verify(claim_id: int) -> Response:  # noqa: PLR0911
    """Re-run the proof provider for one active account-owned claim."""
    uid = current_user_id()
    assert uid is not None  # noqa: S101 - write_guard guarantees this
    user = common.require_policy_or_abort(authz.ACTION_PRIVATE_WRITE, authz.Resource(owner_user_id=uid))
    with db.session_scope() as s:
        stored_user = author_repository.user_by_id(s, user.id)
        row = author_repository.owned_claim(s, user, claim_id)
        if stored_user is None or row is None:
            return common.deny(common.HTTP_NOT_FOUND, "claim not found")
        if row.revoked_at is not None:
            return common.deny(common.HTTP_CONFLICT, "revoked claims cannot be verified")
        method = row.verification_method
        if method == AUTHOR_CLAIM_AUTHOR_DISPLAY_NAME:
            return common.deny(common.HTTP_CONFLICT, "a listed author name is identity evidence and cannot self-verify")
        if method == AUTHOR_CLAIM_TOOLHUB_WRITE_ACCESS:
            return common.deny(common.HTTP_CONFLICT, "Toolhub record authority is verified automatically")
        if method == AUTHOR_CLAIM_TOOLINFO_URL_CONTROL:
            evidence = row.evidence_payload if isinstance(row.evidence_payload, dict) else {}
            challenge_id = clean_int(evidence.get("challengeId"))
            challenge = author_repository.challenge_by_id(s, challenge_id) if challenge_id is not None else None
            if challenge is None or challenge.user_id != stored_user.id:
                return common.deny(common.HTTP_NOT_FOUND, "claim challenge not found")
            updated, error = common.verify_control_challenge_record(s, stored_user, challenge)
            if error is not None:
                return error
            assert updated is not None  # noqa: S101 - helper returned no error
            return jsonify(
                {"ok": True, "claim": common.claim_payload(updated), "challenge": challenge_payload(challenge)}
            )
    return _verify_external_claim(stored_user, row)


def _verify_external_claim(stored_user: User, row: ToolAuthorClaim) -> Response:
    """Fetch external proof without retaining a read connection or write lock."""
    method = row.verification_method
    tool, error = common.claim_tool_or_error(row.tool_name)
    if error is not None:
        return error
    assert tool is not None  # noqa: S101 - helper returned no error
    item = None
    authors = [row.author_name]
    if method == AUTHOR_CLAIM_SIGNED_TOOLINFO:
        try:
            item = fetch_matching_item(row.evidence_url or "", row.tool_name)
        except Exception:  # noqa: BLE001 - normalize bounded external proof failures
            report_failure("fetch_signed_toolinfo")
            return common.bad("Could not read signed toolinfo. Check the URL and tool name, then retry.")
        authors = author_names_from_toolinfo(item) or [stored_user.username]
    elif method != AUTHOR_CLAIM_TOOLFORGE_MAINTAINER:
        return common.bad("unsupported claim method")
    with db.session_scope() as s:
        if not author_repository.proof_is_current(s, stored_user, row, authors):
            return common.deny(common.HTTP_CONFLICT, "claim changed during verification")
        if item is not None:
            rows = compat.value("SIGNED_TOOLINFO_PROVIDER").verify(
                s, stored_user, toolinfo=item, evidence_url=row.evidence_url
            )
        else:
            rows = compat.value("TOOLFORGE_MAINTAINER_PROVIDER").verify(
                s,
                stored_user,
                tool_name=row.tool_name,
                author_names=authors,
                toolhub_tool=tool,
            )
        updated = rows[0] if rows else row
        s.flush()
        maintainer_index.sync_author_claim_edges(s, tool_names=[row.tool_name], user_ids=[stored_user.id])
        return jsonify({"ok": True, "claim": common.claim_payload(updated)})


@v1_claims_bp.route("/v1/claims/<int:claim_id>/", methods=["DELETE"])
@write_guard
def v1_claim_revoke(claim_id: int) -> Response:
    """Revoke one local claim and withdraw its derived relationship evidence."""
    uid = current_user_id()
    assert uid is not None  # noqa: S101 - write_guard guarantees this
    user = common.require_policy_or_abort(authz.ACTION_PRIVATE_DELETE, authz.Resource(owner_user_id=uid))
    with db.session_scope() as s:
        author_repository.lock_claim_owner(s, user)
        row = author_repository.owned_claim(s, user, claim_id)
        if row is None:
            return common.deny(common.HTTP_NOT_FOUND, "claim not found")
        evidence = row.evidence_payload if isinstance(row.evidence_payload, dict) else {}
        challenge_id = clean_int(evidence.get("challengeId"))
        challenge = author_repository.lock_control_challenge(s, challenge_id) if challenge_id is not None else None
        if challenge is not None and challenge.user_id == user.id and challenge.status == CHALLENGE_STATUS_PENDING:
            challenge.status = CHALLENGE_STATUS_EXPIRED
        row.revoked_at = row.revoked_at or utcnow()
        row.updated_at = utcnow()
        maintainer_index.sync_author_claim_edges(s, tool_names=[row.tool_name], user_ids=[user.id])
        return jsonify({"ok": True, "claim": common.claim_payload(row)})

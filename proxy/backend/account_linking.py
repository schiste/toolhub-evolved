# SPDX-License-Identifier: GPL-3.0-or-later
"""Authenticated, replay-safe external account reconnection proofs."""

from __future__ import annotations

import hashlib
import secrets
import shlex
import subprocess
import tempfile
from collections.abc import Callable, Mapping
from datetime import datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING

from sqlalchemy import func, or_, select, update

from backend import identity_graph, people_index, public_identity
from backend.lifecycle import InvalidStateTransitionError
from backend.models import (
    AccountLinkChallenge,
    PersonAccountBinding,
    ToolforgeAccountProjection,
    ToolforgeMembershipProjection,
    User,
    utcnow,
)

if TYPE_CHECKING:
    from sqlalchemy.orm import Session

CHALLENGE_TTL = timedelta(minutes=10)
MAX_ATTEMPTS = 5
MAX_SIGNATURE_BYTES = 16_384
SIGNATURE_NAMESPACE = "toolhub-evolved"
SSH_KEYGEN = "/usr/bin/ssh-keygen"
TOOLSADMIN_SSH_KEYS_URL = "https://toolsadmin.wikimedia.org/profile/settings/ssh-keys/"
TOOLSADMIN_PROFILE_URL = "https://toolsadmin.wikimedia.org/profile/"
ERROR_ACCOUNT_NOT_FOUND = "Toolforge account was not found or is ambiguous"
ERROR_ALREADY_CONNECTED = "This Toolforge account is already connected"
ERROR_CONNECTED_ELSEWHERE = "This Toolforge account is connected to another person"
ERROR_CHALLENGE_NOT_FOUND = "Account-link challenge was not found"
ERROR_CHALLENGE_USED = "Account-link challenge has already been used"
ERROR_CHALLENGE_EXPIRED = "Account-link challenge has expired"
ERROR_TOO_MANY_ATTEMPTS = "Account-link challenge has too many failed attempts"
ERROR_CHALLENGE_MISMATCH = "Account-link challenge does not match"
ERROR_SIGNATURE_INVALID = "SSH signature was not valid for this Toolforge account"
ERROR_ACCOUNT_UNAVAILABLE = "Toolforge account is no longer available"
ERROR_NO_SSH_KEY = "This Toolforge account has no public SSH key available for verification"

KeyLoader = Callable[[str], list[str]]
SignatureVerifier = Callable[[str, str, list[str]], bool]


class AccountLinkError(ValueError):
    """A safe user-facing account-link failure."""


def _error(message: str) -> AccountLinkError:
    return AccountLinkError(message)


def _clean(value: object, limit: int = 255) -> str:
    return str(value or "").strip()[:limit]


def _person_for_user(session: Session, user: User):  # noqa: ANN202 - SQLAlchemy model type is evident
    return people_index.link_user(session, user)


def _toolforge_accounts(session: Session, external_ids: list[str]) -> dict[str, dict[str, object]]:
    """Load each account and membership count once for both link-state lists."""
    summaries: dict[str, dict[str, object]] = {}
    for batch in people_index.query_batches(external_ids):
        counts = dict(
            session.execute(
                select(ToolforgeMembershipProjection.uid_number, func.count())
                .where(ToolforgeMembershipProjection.uid_number.in_(batch))
                .group_by(ToolforgeMembershipProjection.uid_number)
            ).all()
        )
        for account in session.execute(
            select(
                ToolforgeAccountProjection.uid_number,
                ToolforgeAccountProjection.developer_username,
                ToolforgeAccountProjection.uid,
                ToolforgeAccountProjection.ssh_key_count,
            ).where(ToolforgeAccountProjection.uid_number.in_(batch))
        ):
            summaries[account.uid_number] = {
                "username": account.developer_username,
                "developerUsername": account.developer_username,
                "shellUsername": account.uid,
                "toolCount": counts.get(account.uid_number, 0),
                "sshSignatureAvailable": account.ssh_key_count > 0,
            }
    return summaries


def link_state(session: Session, user: User) -> dict[str, object]:
    """Describe verified and candidate accounts for the signed-in person."""
    person = _person_for_user(session, user)
    rows = session.execute(
        select(
            PersonAccountBinding.provider,
            PersonAccountBinding.external_id,
            PersonAccountBinding.status,
            PersonAccountBinding.proof_method,
            PersonAccountBinding.confidence,
            PersonAccountBinding.verified_at,
        ).where(
            PersonAccountBinding.person_id == person.id,
            PersonAccountBinding.revoked_at.is_(None),
        )
    ).all()
    accounts = _toolforge_accounts(
        session, [row.external_id for row in rows if row.provider == identity_graph.PROVIDER_TOOLFORGE]
    )
    bindings = []
    candidates = []
    for row in rows:
        provider_data = accounts.get(row.external_id, {}) if row.provider == identity_graph.PROVIDER_TOOLFORGE else {}
        bindings.append(
            {
                "provider": row.provider,
                "externalId": row.external_id,
                "status": row.status,
                "proofMethod": row.proof_method,
                "confidence": row.confidence,
                "verifiedAt": row.verified_at.isoformat() + "Z" if row.verified_at else None,
                **provider_data,
            }
        )
        if provider_data and row.status == identity_graph.STATUS_CANDIDATE:
            candidates.append(
                {
                    "provider": row.provider,
                    "externalId": row.external_id,
                    "status": row.status,
                    "proofMethod": row.proof_method,
                    **provider_data,
                }
            )
    return {
        "personId": person.public_id,
        "bindings": bindings,
        "candidates": candidates,
        "upstreamRepair": {
            "profileUrl": TOOLSADMIN_PROFILE_URL,
            "sshKeysUrl": TOOLSADMIN_SSH_KEYS_URL,
        },
        "proofMethods": {
            "toolforgeSul": True,
            "toolforgeSshSignature": Path(SSH_KEYGEN).is_file()
            and bool(
                session.scalar(
                    select(
                        select(ToolforgeAccountProjection.uid_number)
                        .where(ToolforgeAccountProjection.ssh_key_count > 0)
                        .exists()
                    )
                )
            ),
            "toolControl": False,
        },
    }


def _account_by_username(session: Session, username: str) -> ToolforgeAccountProjection:
    normalized = _clean(username).casefold()
    rows = list(
        session.execute(
            select(ToolforgeAccountProjection).where(
                or_(
                    ToolforgeAccountProjection.normalized_developer_username == normalized,
                    ToolforgeAccountProjection.normalized_uid == normalized,
                ),
                ToolforgeAccountProjection.disabled.is_(False),
            )
        ).scalars()
    )
    if len(rows) != 1:
        raise _error(ERROR_ACCOUNT_NOT_FOUND)
    return rows[0]


def start_toolforge_challenge(session: Session, user: User, username: str) -> dict[str, object]:
    """Issue one challenge bound to this user and immutable Toolforge account."""
    account = _account_by_username(session, username)
    if account.ssh_key_count <= 0 or not Path(SSH_KEYGEN).is_file():
        raise _error(ERROR_NO_SSH_KEY)
    person = _person_for_user(session, user)
    existing = identity_graph.verified_person_for_account(
        session, identity_graph.PROVIDER_TOOLFORGE, account.uid_number
    )
    if existing is not None:
        if existing.id == person.id:
            raise _error(ERROR_ALREADY_CONNECTED)
        raise _error(ERROR_CONNECTED_ELSEWHERE)
    challenge_id = secrets.token_urlsafe(24)[:64]
    nonce = secrets.token_urlsafe(32)
    expires_at = utcnow() + CHALLENGE_TTL
    challenge = "\n".join(
        [
            "toolhub-evolved-account-link-v1",
            f"challenge-id:{challenge_id}",
            f"toolhub-user-id:{user.wm_sub}",
            f"person-id:{person.public_id}",
            f"toolforge-uid-number:{account.uid_number}",
            f"nonce:{nonce}",
            f"expires:{expires_at.isoformat()}Z",
        ]
    )
    session.add(
        AccountLinkChallenge(
            id=challenge_id,
            user_id=user.id,
            provider=identity_graph.PROVIDER_TOOLFORGE,
            external_id=account.uid_number,
            challenge_hash=hashlib.sha256(challenge.encode()).hexdigest(),
            expires_at=expires_at,
            attempts=0,
        )
    )
    return {
        "challengeId": challenge_id,
        "provider": "toolforge",
        "username": account.developer_username,
        "developerUsername": account.developer_username,
        "shellUsername": account.uid,
        "externalId": account.uid_number,
        "challenge": challenge,
        "expiresAt": expires_at.isoformat() + "Z",
        "namespace": SIGNATURE_NAMESPACE,
        "command": (
            f"printf %s {shlex.quote(challenge)} | ssh-keygen -Y sign -f ~/.ssh/id_ed25519 -n {SIGNATURE_NAMESPACE}"
        ),
    }


def load_toolforge_ssh_keys(uid_number: str) -> list[str]:
    """Read public SSH keys for exactly one immutable developer account."""
    from backend import ldap_client  # noqa: PLC0415 - defer the optional directory driver

    if ldap_client.Connection is None or ldap_client.Server is None or ldap_client.escape_filter_chars is None:
        return []
    escaped = ldap_client.escape_filter_chars(_clean(uid_number, 64))
    server = ldap_client.Server(
        public_identity.TOOLFORGE_LDAP_URI,
        use_ssl=True,
        connect_timeout=public_identity.TOOLFORGE_LDAP_TIMEOUT,
    )
    connection = ldap_client.Connection(
        server,
        receive_timeout=public_identity.TOOLFORGE_LDAP_TIMEOUT,
        auto_bind=True,
        read_only=True,
    )
    try:
        connection.search(
            public_identity.TOOLFORGE_LDAP_BASE_DN,
            f"(&(objectClass=posixAccount)(uidNumber={escaped}))",
            attributes=["uidNumber", "sshPublicKey"],
            size_limit=2,
        )
        if len(connection.entries) != 1:
            return []
        row: Mapping[str, object] = connection.entries[0].entry_attributes_as_dict
        resolved = row.get("uidNumber") or []
        resolved_id = _clean(resolved[0] if isinstance(resolved, (list, tuple)) and resolved else resolved, 64)
        if resolved_id != uid_number:
            return []
        values = row.get("sshPublicKey") or []
        return [_clean(value, 4096) for value in values if _clean(value, 4096)] if isinstance(values, list) else []
    finally:
        connection.unbind()


def verify_ssh_signature(challenge: str, signature: str, public_keys: list[str]) -> bool:
    """Verify an OpenSSH SSHSIG against any key published for the account."""
    safe_keys = [
        key
        for key in public_keys
        if "\n" not in key
        and "\r" not in key
        and key.split(" ", 1)[0]
        in {"ssh-ed25519", "ssh-rsa", "ecdsa-sha2-nistp256", "ecdsa-sha2-nistp384", "sk-ssh-ed25519@openssh.com"}
    ]
    if not safe_keys or not signature.startswith("-----BEGIN SSH SIGNATURE-----"):
        return False
    if len(signature.encode()) > MAX_SIGNATURE_BYTES or not Path(SSH_KEYGEN).is_file():
        return False
    with tempfile.TemporaryDirectory(prefix="toolhub-account-link-") as directory:
        allowed_path = Path(directory) / "allowed_signers"
        signature_path = Path(directory) / "signature"
        allowed_path.write_text("".join(f"toolhub-evolved {key}\n" for key in safe_keys), encoding="utf-8")
        signature_path.write_text(signature, encoding="utf-8")
        result = subprocess.run(  # noqa: S603 - fixed executable and argument vector
            [
                SSH_KEYGEN,
                "-Y",
                "verify",
                "-f",
                allowed_path,
                "-I",
                "toolhub-evolved",
                "-n",
                SIGNATURE_NAMESPACE,
                "-s",
                signature_path,
            ],
            input=challenge,
            text=True,
            capture_output=True,
            timeout=5,
            check=False,
        )
    return result.returncode == 0


def _require_open(row: AccountLinkChallenge, now: datetime) -> None:
    """Completed outranks expiry, which in turn outranks the failed-attempt limit."""
    if row.completed_at is not None:
        raise InvalidStateTransitionError(ERROR_CHALLENGE_USED)
    if row.expires_at <= now:
        raise InvalidStateTransitionError(ERROR_CHALLENGE_EXPIRED)
    if row.attempts >= MAX_ATTEMPTS:
        raise InvalidStateTransitionError(ERROR_TOO_MANY_ATTEMPTS)


def _open_challenge(
    session: Session, user: User, challenge_id: str, *, lock: bool
) -> tuple[AccountLinkChallenge, datetime]:
    if lock:
        # A matching write acquires the row before refresh even on SQLite, which
        # ignores FOR UPDATE. Do not hold this lock across the external proof.
        session.execute(
            update(AccountLinkChallenge)
            .where(
                AccountLinkChallenge.id == challenge_id,
                AccountLinkChallenge.user_id == user.id,
                AccountLinkChallenge.provider == identity_graph.PROVIDER_TOOLFORGE,
            )
            .values(id=AccountLinkChallenge.id)
            .execution_options(synchronize_session=False)
        )
    row = session.get(AccountLinkChallenge, challenge_id, populate_existing=lock, with_for_update=lock)
    if row is None or row.user_id != user.id or row.provider != identity_graph.PROVIDER_TOOLFORGE:
        raise _error(ERROR_CHALLENGE_NOT_FOUND)
    now = utcnow()
    try:
        _require_open(row, now)
    except InvalidStateTransitionError as exc:
        raise _error(str(exc)) from exc
    return row, now


def complete_toolforge_challenge(  # noqa: PLR0913 - injected proof providers keep tests deterministic
    session: Session,
    user: User,
    *,
    challenge_id: str,
    challenge: str,
    signature: str,
    key_loader: KeyLoader = load_toolforge_ssh_keys,
    verifier: SignatureVerifier = verify_ssh_signature,
) -> dict[str, object]:
    """Verify, consume, and turn one challenge into a durable account binding."""
    key = _clean(challenge_id, 64)
    row, _ = _open_challenge(session, user, key, lock=False)
    if hashlib.sha256(challenge.encode()).hexdigest() != row.challenge_hash:
        row, _ = _open_challenge(session, user, key, lock=True)
        row.attempts += 1
        row.last_error = "challenge_mismatch"
        raise _error(ERROR_CHALLENGE_MISMATCH)
    public_keys = key_loader(row.external_id)
    valid = verifier(challenge, signature, public_keys)
    # Re-read after the external lookup, holding the row only while consuming the proof.
    row, checked_at = _open_challenge(session, user, key, lock=True)
    if not valid:
        row.attempts += 1
        row.last_error = "signature_invalid"
        raise _error(ERROR_SIGNATURE_INVALID)
    account = session.get(ToolforgeAccountProjection, row.external_id, populate_existing=True, with_for_update=True)
    if account is None or account.disabled:
        raise _error(ERROR_ACCOUNT_UNAVAILABLE)
    person = _person_for_user(session, user)
    binding = identity_graph.bind_toolforge_account(
        session,
        account=account,
        person=person,
        proof_method=identity_graph.PROOF_AUTHENTICATED,
        confidence=100,
        evidence={
            "challengeId": row.id,
            "toolforgeUidNumber": account.uid_number,
            "verification": "openssh_sshsig",
        },
        verified_by_user_id=user.id,
    )
    row.completed_at = checked_at
    row.last_error = None
    identity_graph.synchronize(session)
    return {
        "ok": True,
        "provider": binding.provider,
        "externalId": binding.external_id,
        "status": binding.status,
        "proofMethod": binding.proof_method,
    }

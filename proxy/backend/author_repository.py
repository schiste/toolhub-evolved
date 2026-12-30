# SPDX-License-Identifier: GPL-3.0-or-later
"""Account, proof and signing key persistence with account-scoped ownership predicates."""

from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session
from sqlalchemy.sql import ColumnElement

from backend.models import ToolAuthorClaim, ToolAuthorKey, ToolinfoControlChallenge, User
from backend.sync import AUTHOR_CLAIM_TOOLINFO_URL_CONTROL


def author_claim_owned_by(user: User) -> ColumnElement[bool]:
    """Match stable account ownership, with a narrow legacy username fallback."""
    return or_(
        ToolAuthorClaim.user_id == user.id,
        and_(ToolAuthorClaim.user_id.is_(None), ToolAuthorClaim.toolhub_username == user.username),
    )


def author_key_owned_by(user: User) -> ColumnElement[bool]:
    """Match stable account ownership, with a narrow legacy username fallback."""
    return or_(
        ToolAuthorKey.user_id == user.id,
        and_(ToolAuthorKey.user_id.is_(None), ToolAuthorKey.toolhub_username == user.username),
    )


def user_by_id(s: Session, uid: int) -> User | None:
    return s.get(User, uid)


def active_key_count(s: Session, user: User) -> int:
    return s.execute(
        select(func.count())
        .select_from(ToolAuthorKey)
        .where(author_key_owned_by(user), ToolAuthorKey.revoked_at.is_(None))
    ).scalar_one()


def claims_for_tool(s: Session, tool_name: str, user: User) -> list[ToolAuthorClaim]:
    return list(
        s.execute(
            select(ToolAuthorClaim)
            .where(ToolAuthorClaim.tool_name == tool_name, author_claim_owned_by(user))
            .order_by(ToolAuthorClaim.created_at.desc(), ToolAuthorClaim.id.desc())
        ).scalars()
    )


@dataclass(frozen=True)
class Challenge:
    """Issued challenge and its validity window."""

    token: str
    status: str
    created_at: datetime
    expires_at: datetime


def add_challenge(
    s: Session, user: User, tool_name: str, toolinfo_url: str, challenge: Challenge
) -> ToolinfoControlChallenge:
    row = ToolinfoControlChallenge(
        user_id=user.id,
        tool_name=tool_name,
        toolinfo_url=toolinfo_url,
        challenge_token=challenge.token,
        status=challenge.status,
        created_at=challenge.created_at,
        expires_at=challenge.expires_at,
    )
    s.add(row)
    s.flush()
    return row


def owned_claim(s: Session, user: User, claim_id: int) -> ToolAuthorClaim | None:
    return s.execute(
        select(ToolAuthorClaim).where(ToolAuthorClaim.id == claim_id, author_claim_owned_by(user))
    ).scalar_one_or_none()


def challenge_by_id(s: Session, challenge_id: int) -> ToolinfoControlChallenge | None:
    return s.get(ToolinfoControlChallenge, challenge_id)


def owned_keys(s: Session, user: User) -> list[ToolAuthorKey]:
    return list(
        s.execute(
            select(ToolAuthorKey)
            .where(author_key_owned_by(user))
            .order_by(ToolAuthorKey.revoked_at.is_not(None), ToolAuthorKey.created_at, ToolAuthorKey.id)
        ).scalars()
    )


def owned_key(s: Session, user: User, key_id: str) -> ToolAuthorKey | None:
    return s.execute(
        select(ToolAuthorKey).where(author_key_owned_by(user), ToolAuthorKey.key_id == key_id)
    ).scalar_one_or_none()


def add_key(s: Session, user: User, key_id: str, public_key: str, algorithm: str) -> ToolAuthorKey:
    row = ToolAuthorKey(
        toolhub_username=user.username,
        user_id=user.id,
        key_id=key_id,
        public_key=public_key,
        algorithm=algorithm,
    )
    s.add(row)
    s.flush()
    return row


def lock_control_challenge(s: Session, challenge_id: int) -> ToolinfoControlChallenge | None:
    """Read the current state after any external fetch, before accepting its result."""
    return s.get(ToolinfoControlChallenge, challenge_id, populate_existing=True, with_for_update=True)


def control_claims(s: Session, user: User, tool_name: str) -> list[ToolAuthorClaim]:
    """Include revoked and superseding proofs so a replay cannot recreate them."""
    stmt = (
        select(ToolAuthorClaim)
        .where(
            author_claim_owned_by(user),
            ToolAuthorClaim.tool_name == tool_name,
            ToolAuthorClaim.verification_method == AUTHOR_CLAIM_TOOLINFO_URL_CONTROL,
        )
        .execution_options(populate_existing=True)
        .with_for_update()
    )
    return list(s.execute(stmt).scalars())

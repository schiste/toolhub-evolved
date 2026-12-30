# SPDX-License-Identifier: GPL-3.0-or-later
"""Authentication identities and local cookie invalidation in the caller's transaction."""

from sqlalchemy import select
from sqlalchemy.orm import Session

from backend import authz
from backend.models import User


def session_user(s: Session, uid: int) -> User | None:
    """Load the user identified by a server-verified session."""
    return s.get(User, uid)


def store_login(s: Session, toolhub_user_id: str, username: str, *, wikimedia_global_user_id: str = "") -> User:
    """Save login authority, retaining a known global ID if the provider omitted it."""
    user = s.execute(select(User).where(User.wm_sub == toolhub_user_id)).scalar_one_or_none()
    if user is None:
        user = User(
            wm_sub=toolhub_user_id,
            username=username,
            wikimedia_global_user_id=wikimedia_global_user_id or None,
            role=authz.role_for_login(toolhub_user_id, username),
        )
        s.add(user)
        s.flush()
    else:
        user.username = username
        if wikimedia_global_user_id:
            user.wikimedia_global_user_id = wikimedia_global_user_id
        user.role = authz.role_for_login(toolhub_user_id, username, user.role)
    return user


def invalidate_sessions(s: Session, uid: int) -> None:
    """Strand every cookie already issued to this user."""
    user = session_user(s, uid)
    if user is not None:
        user.session_epoch = (user.session_epoch or 0) + 1

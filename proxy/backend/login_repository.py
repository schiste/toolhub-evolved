# SPDX-License-Identifier: GPL-3.0-or-later
"""Authentication identities and local cookie invalidation in the caller's transaction."""

from sqlalchemy import select, update
from sqlalchemy.dialects.mysql import insert as mysql_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from backend import authz
from backend.models import User


def session_user(s: Session, uid: int) -> User | None:
    """Load the user identified by a server-verified session."""
    return s.get(User, uid)


def store_login(s: Session, toolhub_user_id: str, username: str, *, wikimedia_global_user_id: str = "") -> User:
    """Save login authority, retaining a known global ID if the provider omitted it."""
    # Reserve the unique subject before looking up its role. This also takes
    # SQLite's write lock before a concurrent login can observe a missing row.
    identity = {"wm_sub": toolhub_user_id, "username": username}
    if s.get_bind().dialect.name in {"mysql", "mariadb"}:
        seed = mysql_insert(User).values(**identity)
        s.execute(seed.on_duplicate_key_update(wm_sub=User.wm_sub))
    else:
        insert = sqlite_insert(User).values(**identity)
        s.execute(insert.on_conflict_do_nothing(index_elements=[User.wm_sub]))
    user = s.scalars(
        select(User).where(User.wm_sub == toolhub_user_id).with_for_update().execution_options(populate_existing=True)
    ).one()
    user.username = username
    if wikimedia_global_user_id:
        user.wikimedia_global_user_id = wikimedia_global_user_id
    user.role = authz.role_for_login(toolhub_user_id, username, user.role)
    return user


def lock_user(s: Session, uid: int) -> User | None:
    """Lock the parent before reading its possibly absent grant, refreshing any stale identity."""
    if s.get_bind().dialect.name == "sqlite":
        # SQLite ignores FOR UPDATE. A no-op UPDATE reserves the writer even
        # inside an existing transaction, without incrementing the epoch.
        s.execute(update(User).where(User.id == uid).values(session_epoch=User.session_epoch))
    return s.get(User, uid, with_for_update=True, populate_existing=True)


def invalidate_sessions(s: Session, uid: int) -> None:
    """Strand every cookie already issued to this user."""
    s.execute(update(User).where(User.id == uid).values(session_epoch=User.session_epoch + 1))

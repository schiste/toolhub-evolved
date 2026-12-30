# SPDX-License-Identifier: GPL-3.0-or-later
# cspell:words PRIMARYKEY
"""Short committed reservations. A provider call never pins the lease connection."""

from collections.abc import Callable, Iterator
from contextlib import AbstractContextManager, contextmanager
from contextvars import ContextVar
from datetime import timedelta
from sqlite3 import SQLITE_CONSTRAINT_PRIMARYKEY
from uuid import uuid4

from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from backend.models import MutationLease, utcnow

Scope = Callable[[], AbstractContextManager[Session]]
_current: ContextVar[tuple[str, int] | None] = ContextVar("mutation_lease", default=None)
# Official writes use bounded network calls. Recover crashed workers without
# automatically replaying a request with an ambiguous provider outcome.
LIFETIME = timedelta(minutes=10)


class MutationConflictError(RuntimeError):
    """An operation is busy or no longer owns its write."""


def check_ownership(session: Session) -> None:
    """Fence commits from paused workers that lost their lease during remote I/O."""
    owned = _current.get()
    if owned is None:
        return
    token, count = owned
    rows = session.scalars(
        select(MutationLease.resource)
        .where(MutationLease.owner == token, MutationLease.expires_at > utcnow())
        .with_for_update()
    ).all()
    if len(rows) != count:
        raise MutationConflictError


def _insert(scope: Scope, keys: list[str], token: str) -> None:
    until = utcnow() + LIFETIME
    with scope() as session:
        session.add_all([MutationLease(resource=key, owner=token, expires_at=until) for key in keys])


def duplicate_key(exc: IntegrityError) -> bool:
    """Only treat the supported unique-key errors as conflicting inserts."""
    return getattr(exc.orig, "sqlite_errorcode", None) == SQLITE_CONSTRAINT_PRIMARYKEY or getattr(exc.orig, "args", ())[
        :1
    ] == (1062,)


def _claim(scope: Scope, keys: list[str], token: str) -> None:
    # Insert first. A locking read of an absent key can deadlock competing
    # InnoDB inserts. Only reclaim expired rows after a unique-key conflict.
    retried = False
    while True:
        try:
            _insert(scope, keys, token)
        except IntegrityError as exc:
            if not duplicate_key(exc):
                raise
            with scope() as session:
                expired = (
                    session.query(MutationLease)
                    .filter(MutationLease.resource.in_(keys), MutationLease.expires_at <= utcnow())
                    .delete(synchronize_session=False)
                )
            if not expired or retried:
                raise MutationConflictError from exc
            retried = True
        else:
            return


@contextmanager
def hold(scope: Scope, resources: set[str]) -> Iterator[None]:
    """Acquire all keys in deterministic order and release only this owner's rows."""
    token = uuid4().hex
    _claim(scope, sorted(resources), token)
    reset = _current.set((token, len(resources)))
    try:
        yield
    finally:
        _current.reset(reset)
        with scope() as session:
            session.execute(delete(MutationLease).where(MutationLease.owner == token))

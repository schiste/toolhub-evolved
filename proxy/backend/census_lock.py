# SPDX-License-Identifier: GPL-3.0-or-later
"""Admission and stale-write checks for per-wiki script census workers."""

from __future__ import annotations

from contextlib import contextmanager
from hashlib import sha256
from threading import Lock
from typing import TYPE_CHECKING

from sqlalchemy import and_, update

from backend import db
from backend.lifecycle import InvalidStateTransitionError
from backend.models import UserScriptCensusState

if TYPE_CHECKING:
    from collections.abc import Iterator

    from sqlalchemy.orm import Session
    from sqlalchemy.sql.elements import ColumnElement


# SQLite has no advisory locks. Keep entries only for the lifetime of a worker.
_active: set[str] = set()
_guard = Lock()
_BUSY = "A census is already running for this wiki"


@contextmanager
def wiki_lock(wiki: str) -> Iterator[None]:
    """Admit one sweep or watch per wiki before it reads the initial cursor."""
    name = "census:" + sha256(wiki.casefold().encode()).hexdigest()[:48]
    with _guard:
        if name in _active:
            raise InvalidStateTransitionError(_BUSY)
        _active.add(name)
    try:
        with db.advisory_lock(name) as acquired:
            if not acquired:
                raise InvalidStateTransitionError(_BUSY)
            yield
    finally:
        with _guard:
            _active.remove(name)


def same_window(expected: UserScriptCensusState) -> ColumnElement[bool]:
    """Match the detached state read before asking a remote wiki for content."""
    return and_(
        UserScriptCensusState.wiki == expected.wiki,
        UserScriptCensusState.status == expected.status,
        UserScriptCensusState.last_started_at == expected.last_started_at,
        UserScriptCensusState.last_success_at == expected.last_success_at,
        UserScriptCensusState.sweeps_completed == expected.sweeps_completed,
        UserScriptCensusState.sweep_cursor == expected.sweep_cursor,
        UserScriptCensusState.changes_cursor == expected.changes_cursor,
    )


@contextmanager
def write_window(expected: UserScriptCensusState | None) -> Iterator[Session]:
    """Fence each batch even if the advisory connection dropped during a request."""
    with db.session_scope() as session:
        # Standalone ingestion has no census cursor. Scheduled work always supplies one.
        if expected is not None:
            # Lock only the matching generation. SQLAlchemy enables FOUND_ROWS
            # on MariaDB, so this counts matches and also locks SQLite writers.
            result = session.connection().execute(
                update(UserScriptCensusState).where(same_window(expected)).values(wiki=UserScriptCensusState.wiki)
            )
            if result.rowcount != 1:
                message = "A superseded worker cannot advance the census"
                raise InvalidStateTransitionError(message)
        yield session

# SPDX-License-Identifier: GPL-3.0-or-later
"""Record creation dates and authors in monotonic ID batches."""

from __future__ import annotations

from typing import TYPE_CHECKING, TypeVar

from backend import db
from backend.models import UserScriptPage, WikiGadget

if TYPE_CHECKING:
    from collections.abc import Callable, Mapping, Sequence

    from sqlalchemy.orm import Session

    from backend.wiki_replica import PageOrigin

_Row = TypeVar("_Row", UserScriptPage, WikiGadget)


def record_origins(
    wiki: str,
    origins: Mapping[str, PageOrigin],
    pending: Callable[[Session, str, int], tuple[_Row, ...]],
    apply_origins: Callable[[Sequence[_Row], Mapping[str, PageOrigin]], int],
) -> int:
    """Advance by last ID even when a missing replica row leaves a whole batch blank."""
    if not origins:
        return 0
    written = 0
    after = 0
    while True:
        with db.session_scope() as session:
            rows = pending(session, wiki, after)
            if not rows:
                return written
            after = rows[-1].id
            written += apply_origins(rows, origins)

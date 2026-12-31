# SPDX-License-Identifier: GPL-3.0-or-later
"""One public landing page per worker, shared by replica writers and readers."""

from datetime import datetime
from threading import RLock
from typing import TypedDict

from backend.cache_json import PreparedJSON


class HomeEntry(TypedDict, total=False):
    """The immutable document and its local reuse deadline."""

    revision: str
    expires_at: datetime
    payload: PreparedJSON


# The outer reader owns the lock through publication. Explicit invalidation
# takes it again when it delegates to the replica repository.
lock = RLock()
entry: HomeEntry = {}


def evict() -> None:
    """Remove every component while the caller owns the publication lock."""
    entry.pop("revision", None)
    entry.pop("expires_at", None)
    entry.pop("payload", None)

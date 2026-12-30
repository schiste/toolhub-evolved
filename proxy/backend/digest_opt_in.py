# SPDX-License-Identifier: GPL-3.0-or-later
"""Consent transitions shared by signed links, account settings and migration."""

from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from datetime import datetime

    from backend.models import DigestSubscription

# Legacy pending rows have no confirmation timestamp. Record the reason when
# one is cancelled without manufacturing a confirmation that never happened.
STOPPED_BEFORE_CONFIRMATION = "Unsubscribed before confirmation"


def subscribe(row: DigestSubscription, now: datetime) -> None:
    """Only an authenticated opt-in can reset a prior suspension or opt-out."""
    row.active = True
    row.confirmed_at = now
    row.updated_at = now
    row.last_error = None


def confirm_pending(row: DigestSubscription, now: datetime) -> bool:
    """Ignore confirmation links superseded by later decisions."""
    if row.confirmed_at is not None or row.last_error == STOPPED_BEFORE_CONFIRMATION:
        return False
    subscribe(row, now)
    return True


def unsubscribe(row: DigestSubscription, now: datetime) -> None:
    if row.confirmed_at is None:
        row.last_error = STOPPED_BEFORE_CONFIRMATION
    row.active = False
    row.updated_at = now

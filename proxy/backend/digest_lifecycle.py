# SPDX-License-Identifier: GPL-3.0-or-later
"""Legal transitions for immutable publications and their delivery outbox."""

from __future__ import annotations

from typing import TYPE_CHECKING, Literal

from backend.lifecycle import InvalidStateTransitionError

if TYPE_CHECKING:
    from backend.models import DigestDelivery, DigestEdition

PUBLICATION_FAILED_STATUS = "publication_failed"
# A content refusal is permanent. Replaying the same text will never clear it.
PUBLICATION_BLOCKED_STATUS = "publication_blocked"
RETRYABLE_PUBLICATION_STATUSES = ("validated", PUBLICATION_FAILED_STATUS)
OPEN_DELIVERY_STATUSES = ("pending", "retry")


def require_publishable(edition: DigestEdition) -> None:
    """Reject attempts to publish a terminal or website-only edition."""
    if edition.status not in RETRYABLE_PUBLICATION_STATUSES:
        message = f"cannot publish digest edition in state {edition.status}"
        raise InvalidStateTransitionError(message)


def settle_publication(edition: DigestEdition, target: str) -> None:
    """Record a publication outcome from a retryable state only."""
    require_publishable(edition)
    if target not in ("published", PUBLICATION_FAILED_STATUS, PUBLICATION_BLOCKED_STATUS):
        message = f"invalid publication outcome {target}"
        raise InvalidStateTransitionError(message)
    edition.status = target


def is_current_attempt(delivery: DigestDelivery, subscription_id: int, expected: DigestDelivery | None) -> bool:
    """Check a locked row against the snapshot taken before sending."""
    if delivery.subscription_id != subscription_id:
        message = "delivery belongs to a different subscription"
        raise InvalidStateTransitionError(message)
    return delivery.status in OPEN_DELIVERY_STATUSES and (
        expected is None
        or (delivery.status, delivery.attempts, delivery.next_attempt_at)
        == (expected.status, expected.attempts, expected.next_attempt_at)
    )


def settle_delivery(
    delivery: DigestDelivery, target: Literal["delivered", "retry", "failed", "suspended", "cancelled"]
) -> None:
    """Only opt-outs cancel without consuming a send attempt."""
    if delivery.status not in OPEN_DELIVERY_STATUSES:
        message = f"cannot settle delivery in state {delivery.status}"
        raise InvalidStateTransitionError(message)
    delivery.status = target
    if target != "cancelled":
        delivery.attempts += 1

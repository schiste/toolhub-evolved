# SPDX-License-Identifier: GPL-3.0-or-later
"""Digest subscription confirmation and restart-safe push delivery outbox."""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import TYPE_CHECKING

from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer
from sqlalchemy import and_, select, update
from sqlalchemy.exc import IntegrityError

from backend import config, db
from backend.digest_lifecycle import OPEN_DELIVERY_STATUSES, is_current_attempt, settle_delivery
from backend.digest_presentation import edition_marker, public_base_url, wiki_plaintext
from backend.models import DigestDelivery, DigestEdition, DigestSubscription, User, utcnow
from backend.public_identity import WikimediaIdentity, WikimediaIdentityProvider
from backend.sync import clean_error
from backend.wikimedia_delivery import WikimediaAPIError, WikimediaClient

if TYPE_CHECKING:
    from sqlalchemy import ColumnElement
    from sqlalchemy.orm import Session

# Longer than the scheduled worker's five-minute lifetime. A crashed worker's
# claim expires without a schema change. An ambiguous emailuser response still
# cannot be deduplicated by the remote API.
DELIVERY_LEASE = timedelta(minutes=10)
CONFIRMATION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60
MAX_ATTEMPTS = 8
MAX_RETRY_HOURS = 24
# A digest is news about its own period, and publication normally follows the
# period end by hours. Measuring lateness as published_at - period_end rather
# than against the wall clock keeps the decision a property of the edition
# itself: it is stable on re-evaluation and identical on every replica. Editions
# published far later than their period are an operator backfill and belong on
# the website, in the feeds and on Meta, but not in an inbox as a burst.
DEFAULT_MAX_PUBLICATION_LATENESS_DAYS = 14


def _serializer() -> URLSafeTimedSerializer:
    secret = config.digest_signing_secret() or config.toolhub_secret_key()
    if not secret:
        message = "DIGEST_SIGNING_SECRET or TOOLHUB_SECRET_KEY is required"
        raise RuntimeError(message)
    return URLSafeTimedSerializer(secret, salt="toolhub-digest-subscriptions-v1")


def subscription_token(subscription_id: int, user_id: int, action: str) -> str:
    """Sign a confirmation or unsubscribe token without exposing user data."""
    return _serializer().dumps({"subscription_id": subscription_id, "user_id": user_id, "action": action})


def read_subscription_token(token: str, action: str) -> tuple[int, int]:
    """Validate a short-lived confirmation or lifetime unsubscribe token."""
    try:
        max_age = CONFIRMATION_MAX_AGE_SECONDS if action == "confirm" else None
        payload = _serializer().loads(token, max_age=max_age)
    except SignatureExpired as exc:
        message = "subscription link expired"
        raise ValueError(message) from exc
    except BadSignature as exc:
        message = "subscription link is invalid"
        raise ValueError(message) from exc
    if not isinstance(payload, dict) or payload.get("action") != action:
        message = "subscription link action is invalid"
        raise ValueError(message)
    try:
        return int(payload["subscription_id"]), int(payload["user_id"])
    except (KeyError, TypeError, ValueError) as exc:
        message = "subscription link payload is invalid"
        raise ValueError(message) from exc


def unsubscribe_url(subscription: DigestSubscription) -> str:
    """Return the signed one-click unsubscribe URL for a subscription."""
    token = subscription_token(subscription.id, subscription.user_id, "unsubscribe")
    return f"{public_base_url()}/digests/unsubscribe?token={token}"


def max_publication_lateness_days() -> int:
    """Return how long after its period an edition may still be pushed."""
    raw = config.digest_max_publication_lateness_days().strip()
    if not raw:
        return DEFAULT_MAX_PUBLICATION_LATENESS_DAYS
    try:
        days = int(raw)
    except ValueError as exc:
        message = "DIGEST_MAX_PUBLICATION_LATENESS_DAYS must be an integer number of days"
        raise ValueError(message) from exc
    if days < 1:
        message = "DIGEST_MAX_PUBLICATION_LATENESS_DAYS must be at least 1"
        raise ValueError(message)
    return days


def _eligible_for(edition: DigestEdition) -> ColumnElement[bool]:
    """Apply identical consent terms when queuing and rechecking before delivery."""
    return and_(
        DigestSubscription.active.is_(True),
        DigestSubscription.confirmed_at.is_not(None),
        DigestSubscription.cadence == edition.cadence,
        DigestSubscription.language_code == edition.language_code,
        # The period boundary, not the later publication date, determines consent.
        DigestSubscription.confirmed_at <= edition.period_end,
    )


def _queue_deliveries_once(edition_id: int) -> int:
    created = 0
    with db.session_scope() as session:
        edition = session.get(DigestEdition, edition_id)
        if edition is None or edition.status != "published":
            return 0
        lateness = timedelta(days=max_publication_lateness_days())
        if edition.published_at is None or edition.published_at - edition.period_end > lateness:
            # Backfilled history rather than news. Recovering an edition missed a
            # day or two ago stays well inside the window and still delivers.
            return 0
        subscriptions = list(session.scalars(select(DigestSubscription).where(_eligible_for(edition))))
        existing = set(
            session.execute(
                select(DigestDelivery.subscription_id).where(DigestDelivery.edition_id == edition_id)
            ).scalars()
        )
        for subscription in subscriptions:
            if subscription.id in existing:
                continue
            session.add(DigestDelivery(edition_id=edition_id, subscription_id=subscription.id))
            created += 1
    return created


def queue_deliveries(edition_id: int) -> int:
    """Create missing outbox rows, recovering from a concurrent repair pass."""
    try:
        return _queue_deliveries_once(edition_id)
    except IntegrityError:
        return _queue_deliveries_once(edition_id)


def queue_published_editions() -> int:
    """Backfill delivery rows for every published edition and current subscription."""
    with db.session_scope() as session:
        edition_ids = list(
            session.execute(select(DigestEdition.id).where(DigestEdition.status == "published")).scalars()
        )
    return sum(queue_deliveries(edition_id) for edition_id in edition_ids)


def _deliver(
    edition: DigestEdition,
    subscription: DigestSubscription,
    client: WikimediaClient,
) -> str:
    if subscription.channel == "email":
        body = (
            f"{edition.rendered_text}\n\nCanonical edition: {edition.meta_page_url}"
            f"\n\nUnsubscribe: {unsubscribe_url(subscription)}"
        )
        return client.email_user(
            "meta.wikimedia.org",
            subscription.wiki_username,
            edition.title,
            body,
        )
    if subscription.channel == "talk":
        marker = edition_marker(edition)
        body = (
            f"{marker}\n{wiki_plaintext(edition.introduction)}\n\n"
            f"'''[{edition.meta_page_url} Read the complete digest on Meta-Wiki].'''\n\n"
            f"<small>Manage this subscription at {public_base_url()}/digests.</small>"
        )
        result = client.append_talk_section(
            subscription.wiki_domain,
            subscription.wiki_username,
            edition.title,
            body,
            marker,
        )
        return result.revision_id
    message = f"unsupported digest delivery channel: {subscription.channel}"
    raise ValueError(message)


@dataclass(frozen=True)
class _Claim:
    delivery: DigestDelivery
    edition: DigestEdition
    subscription: DigestSubscription
    global_id: str | None


def _claim_delivery(delivery_id: int, now: datetime) -> _Claim | None:
    """Reserve a due delivery before any external call. The deadline fences stale workers."""
    with db.session_scope() as session:
        claimed = session.connection().execute(
            update(DigestDelivery)
            .where(
                DigestDelivery.id == delivery_id,
                DigestDelivery.status.in_(OPEN_DELIVERY_STATUSES),
                DigestDelivery.next_attempt_at <= now,
            )
            .values(next_attempt_at=now + DELIVERY_LEASE)
        )
        if claimed.rowcount != 1:
            return None
        row = session.execute(
            select(DigestDelivery, DigestEdition, DigestSubscription, User.wikimedia_global_user_id)
            .select_from(DigestDelivery)
            .join(DigestEdition, DigestEdition.id == DigestDelivery.edition_id)
            .join(DigestSubscription, DigestSubscription.id == DigestDelivery.subscription_id)
            .outerjoin(User, User.id == DigestSubscription.user_id)
            .where(DigestDelivery.id == delivery_id)
        ).one_or_none()
        if row is None:
            return None
        delivery, edition, subscription, global_id = row
        return _Claim(delivery, edition, subscription, global_id)


def _locked_recipient(
    session: Session, subscription_id: int, claim: _Claim | None
) -> tuple[DigestSubscription | None, bool]:
    """Lock parent, subscription, then delivery in the same order at each transition."""
    if claim is None:
        return session.get(DigestSubscription, subscription_id, with_for_update=True), True
    expected = claim.subscription
    user = session.get(User, expected.user_id, with_for_update=True)
    # Project eligibility instead of filtering: a withdrawn consent still
    # needs a locked row so a failed attempt can be cancelled, not retried.
    recipient = session.execute(
        select(DigestSubscription, _eligible_for(claim.edition))
        .where(DigestSubscription.id == subscription_id)
        .with_for_update()
    ).one_or_none()
    if recipient is None:
        return None, False
    current, eligible = recipient
    valid = (
        eligible
        and current.channel == expected.channel
        and current.confirmed_at == expected.confirmed_at
        and current.user_id == expected.user_id
        and current.wiki_domain == expected.wiki_domain
        and user is not None
        and user.wikimedia_global_user_id == claim.global_id
    )
    return current, valid


def _current_identity(
    subscription_id: int,
    client: WikimediaClient,
    provider: WikimediaIdentityProvider,
    cache: dict[str, WikimediaIdentity],
) -> WikimediaIdentity:
    """Refresh a rename-safe delivery target and verify its local attachment."""
    with db.session_scope() as session:
        subscription = session.get(DigestSubscription, subscription_id)
        user = session.get(User, subscription.user_id) if subscription is not None else None
        global_id = str(user.wikimedia_global_user_id or "") if user is not None else ""
        domain = subscription.wiki_domain if subscription is not None else ""
    if subscription is None or not global_id:
        message = "subscription has no connected Wikimedia identity"
        raise ValueError(message)
    identity = cache.get(global_id)
    if identity is None:
        identity = provider.lookup(global_id)
        if identity is None:
            message = "connected Wikimedia identity could not be resolved"
            raise RuntimeError(message)
        cache[global_id] = identity
    if not client.user_identity_matches(domain, identity.username, global_id):
        message = f"{identity.username} is not attached to {domain} with the expected CentralAuth identity"
        code = "identity-mismatch"
        raise WikimediaAPIError(code, message, permanent=True, recipient_failure=True)
    with db.session_scope() as session:
        refreshed = session.get(DigestSubscription, subscription_id)
        if refreshed is None:
            message = "digest subscription disappeared during delivery"
            raise ValueError(message)
    return identity


def _record_failure(
    delivery_id: int, subscription_id: int, exc: Exception, now: datetime, *, expected: _Claim | None = None
) -> str:
    """Persist one delivery failure and return its stable outcome label."""
    recipient_failure = isinstance(exc, WikimediaAPIError) and exc.recipient_failure
    with db.session_scope() as session:
        subscription, valid = _locked_recipient(session, subscription_id, expected)
        failed = session.get(DigestDelivery, delivery_id, with_for_update=True)
        if failed is None or not is_current_attempt(failed, subscription_id, expected.delivery if expected else None):
            return "skipped"
        if subscription is not None and not valid:
            settle_delivery(failed, "cancelled")
            return "cancelled"
        failed.last_error = clean_error(str(exc))
        if recipient_failure:
            settle_delivery(failed, "suspended")
            if subscription is not None:
                subscription.active = False
                subscription.last_error = failed.last_error
            session.execute(
                update(DigestDelivery)
                .where(
                    DigestDelivery.subscription_id == subscription_id,
                    DigestDelivery.id != delivery_id,
                    DigestDelivery.status.in_(OPEN_DELIVERY_STATUSES),
                )
                .values(status="cancelled", last_error="subscription disabled after permanent failure")
            )
            return "suspended"
        if failed.attempts + 1 >= MAX_ATTEMPTS:
            settle_delivery(failed, "failed")
            return "failed"
        settle_delivery(failed, "retry")
        delay_hours = min(MAX_RETRY_HOURS, 2 ** max(0, failed.attempts - 1))
        failed.next_attempt_at = now + timedelta(hours=delay_hours)
        return "retry"


def _before_send(claim: _Claim, identity: WikimediaIdentity | None) -> str | None:
    """Revalidate the target and the lease after external identity verification."""
    with db.session_scope() as session:
        subscription, valid = _locked_recipient(session, claim.subscription.id, claim)
        current = session.get(DigestDelivery, claim.delivery.id, with_for_update=True)
        if current is None or not is_current_attempt(current, claim.subscription.id, claim.delivery):
            return "skipped"
        if not valid or subscription is None or identity is None or identity.global_user_id != claim.global_id:
            settle_delivery(current, "cancelled")
            return "cancelled"
        subscription.wiki_username = identity.username
        subscription.updated_at = utcnow()
        claim.subscription.wiki_username = identity.username
        return None


def _deliver_one(
    delivery_id: int,
    wiki: WikimediaClient,
    provider: WikimediaIdentityProvider,
    identity_cache: dict[str, WikimediaIdentity],
    now: datetime,
) -> str:
    """Process one outbox row and return a counter-safe outcome label."""
    claim = _claim_delivery(delivery_id, now)
    if claim is None:
        return "skipped"
    subscription = claim.subscription
    try:
        identity = _current_identity(subscription.id, wiki, provider, identity_cache) if subscription.active else None
        outcome = _before_send(claim, identity)
        if outcome is not None:
            return outcome
        external_id = _deliver(claim.edition, subscription, wiki)
    except (OSError, RuntimeError, ValueError, WikimediaAPIError) as exc:
        return _record_failure(delivery_id, subscription.id, exc, now, expected=claim)
    with db.session_scope() as session:
        stored_subscription, valid = _locked_recipient(session, subscription.id, claim)
        completed = session.get(DigestDelivery, delivery_id, with_for_update=True)
        if completed is not None:
            if not is_current_attempt(completed, subscription.id, claim.delivery):
                return "skipped"
            settle_delivery(completed, "delivered")
            completed.external_id = external_id
            completed.delivered_at = utcnow()
            completed.last_error = None
        if valid and stored_subscription is not None:
            stored_subscription.last_error = None
    return "delivered"


def deliver_pending(
    *,
    limit: int = 100,
    client: WikimediaClient | None = None,
    identity_provider: WikimediaIdentityProvider | None = None,
) -> dict[str, int]:
    """Drain a bounded delivery batch with exponential retries and permanent suspension."""
    now = utcnow()
    with db.session_scope() as session:
        delivery_ids = list(
            session.execute(
                select(DigestDelivery.id)
                .where(
                    DigestDelivery.status.in_(OPEN_DELIVERY_STATUSES),
                    DigestDelivery.next_attempt_at <= now,
                )
                .order_by(DigestDelivery.next_attempt_at, DigestDelivery.id)
                .limit(max(1, min(limit, 500)))
            ).scalars()
        )
    wiki = client or WikimediaClient()
    provider = identity_provider or WikimediaIdentityProvider()
    identity_cache: dict[str, WikimediaIdentity] = {}
    outcomes: Counter[str] = Counter()
    for delivery_id in delivery_ids:
        outcomes[_deliver_one(delivery_id, wiki, provider, identity_cache, utcnow())] += 1
    return {key: outcomes[key] for key in ("delivered", "retry", "suspended", "failed", "cancelled", "skipped")}

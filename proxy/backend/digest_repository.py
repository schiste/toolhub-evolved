# SPDX-License-Identifier: GPL-3.0-or-later
"""Archive queries and subscription persistence for digests."""

from __future__ import annotations

from typing import TYPE_CHECKING, NamedTuple

from sqlalchemy import func, select, update
from sqlalchemy.orm import load_only

from backend.digests import DEFAULT_LANGUAGE, WEBSITE_VISIBLE_STATUSES
from backend.models import DigestEdition, DigestEditionTool, DigestSubscription, User

if TYPE_CHECKING:
    from sqlalchemy.orm import Session


class SubscriptionSettings(NamedTuple):
    """Validated subscription identity within a single account."""

    channel: str
    cadence: str
    language: str
    domain: str


_SUMMARY = (
    DigestEdition.id,
    DigestEdition.cadence,
    DigestEdition.edition_key,
    DigestEdition.language_code,
    DigestEdition.period_start,
    DigestEdition.period_end,
    DigestEdition.title,
    DigestEdition.introduction,
    DigestEdition.published_at,
    DigestEdition.used_fallback,
)
_FEED = (
    DigestEdition.cadence,
    DigestEdition.edition_key,
    DigestEdition.meta_page_url,
    DigestEdition.published_at,
    DigestEdition.title,
    DigestEdition.introduction,
    DigestEdition.rendered_html,
)


def visible_editions(
    session: Session, cadence: str | None, *, limit: int, offset: int, feed: bool = False
) -> list[DigestEdition]:
    statement = (
        select(DigestEdition)
        .options(load_only(*(_FEED if feed else _SUMMARY), raiseload=True))
        .where(
            DigestEdition.status.in_(("published",) if feed else WEBSITE_VISIBLE_STATUSES),
            DigestEdition.language_code == DEFAULT_LANGUAGE,
        )
    )
    if cadence:
        statement = statement.where(DigestEdition.cadence == cadence)
    return list(
        session.execute(
            statement.order_by(DigestEdition.period_end.desc(), DigestEdition.id.desc()).offset(offset).limit(limit)
        ).scalars()
    )


def edition_tool_counts(session: Session, edition_ids: list[int]) -> dict[int, int]:
    rows = session.execute(
        select(DigestEditionTool.edition_id, func.count())
        .where(DigestEditionTool.edition_id.in_(edition_ids))
        .group_by(DigestEditionTool.edition_id)
    ).all()
    return {edition_id: int(count) for edition_id, count in rows}


def archive_size(session: Session, cadence: str | None) -> int:
    total_statement = (
        select(func.count())
        .select_from(DigestEdition)
        .where(
            DigestEdition.status.in_(WEBSITE_VISIBLE_STATUSES),
            DigestEdition.language_code == DEFAULT_LANGUAGE,
        )
    )
    if cadence:
        total_statement = total_statement.where(DigestEdition.cadence == cadence)
    return session.execute(total_statement).scalar_one()


def visible_edition(session: Session, cadence: str, edition_key: str) -> DigestEdition | None:
    return session.execute(
        select(DigestEdition)
        .options(
            load_only(
                *_SUMMARY,
                DigestEdition.rendered_html,
                DigestEdition.meta_page_title,
                DigestEdition.meta_page_url,
                DigestEdition.model_name,
                raiseload=True,
            )
        )
        .where(
            DigestEdition.cadence == cadence,
            DigestEdition.edition_key == edition_key,
            DigestEdition.language_code == DEFAULT_LANGUAGE,
            DigestEdition.status.in_(WEBSITE_VISIBLE_STATUSES),
        )
    ).scalar_one_or_none()


def edition_tools(session: Session, edition_id: int) -> list[DigestEditionTool]:
    return list(
        session.execute(
            select(DigestEditionTool)
            .where(DigestEditionTool.edition_id == edition_id)
            .order_by(DigestEditionTool.position, DigestEditionTool.id)
        ).scalars()
    )


def user_subscriptions(session: Session, uid: int | None) -> list[DigestSubscription]:
    return list(
        session.execute(
            select(DigestSubscription)
            .options(
                load_only(
                    DigestSubscription.id,
                    DigestSubscription.channel,
                    DigestSubscription.cadence,
                    DigestSubscription.language_code,
                    DigestSubscription.wiki_domain,
                    DigestSubscription.wiki_username,
                    DigestSubscription.active,
                    DigestSubscription.confirmed_at,
                    DigestSubscription.created_at,
                    DigestSubscription.last_error,
                    raiseload=True,
                )
            )
            .where(DigestSubscription.user_id == uid)
            .order_by(DigestSubscription.created_at, DigestSubscription.id)
        ).scalars()
    )


def subscriber(session: Session, uid: int | None) -> User | None:
    return session.get(User, uid, with_for_update=True)


def get_or_create_subscription(
    session: Session, uid: int | None, settings: SubscriptionSettings, *, global_id: str
) -> DigestSubscription | None:
    # Serialize on the existing parent even when there is no subscription to
    # lock. A conditional self-update also takes a write lock on SQLite, which
    # ignores FOR UPDATE. SQLAlchemy reports matched rows on MariaDB.
    locked = session.connection().execute(
        update(User)
        .where(User.id == uid, User.wikimedia_global_user_id == global_id)
        .values(wikimedia_global_user_id=User.wikimedia_global_user_id)
    )
    if locked.rowcount != 1:
        return None
    subscription = session.execute(
        select(DigestSubscription)
        .with_for_update()
        .where(
            DigestSubscription.user_id == uid,
            DigestSubscription.channel == settings.channel,
            DigestSubscription.cadence == settings.cadence,
            DigestSubscription.wiki_domain == settings.domain,
            DigestSubscription.language_code == settings.language,
        )
    ).scalar_one_or_none()
    if subscription is None:
        subscription = DigestSubscription(
            user_id=uid,
            channel=settings.channel,
            cadence=settings.cadence,
            language_code=settings.language,
            wiki_domain=settings.domain,
        )
        session.add(subscription)
    return subscription


def get_subscription(session: Session, subscription_id: int) -> DigestSubscription | None:
    return session.get(DigestSubscription, subscription_id, with_for_update=True)

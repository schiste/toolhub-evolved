# SPDX-License-Identifier: GPL-3.0-or-later
"""User-scoped queries and erasure for local data, never official Toolhub data."""

from __future__ import annotations

from typing import TYPE_CHECKING

from sqlalchemy import delete, func, select
from sqlalchemy.orm import load_only

from backend import maintainer_index, people_read
from backend.models import (
    ActivityRow,
    CrawlerUrl,
    DigestDelivery,
    DigestSubscription,
    Favorite,
    Person,
    PersonActivitySummary,
    PersonProfile,
    SourceAnalysisReport,
    ToolAuthorClaim,
    ToolAuthorKey,
    ToolEvent,
    ToolHealthTarget,
    ToolhubToken,
    ToolinfoControlChallenge,
    ToolList,
    ToolMedia,
    ToolOverlay,
    ToolRecord,
    ToolRelationshipEvidence,
    ToolThanks,
)

if TYPE_CHECKING:
    from collections.abc import Iterable

    from sqlalchemy.orm import Session
    from sqlalchemy.sql import ColumnElement


def official_writes_enabled(s: Session, uid: int) -> bool:
    return s.scalar(select(ToolhubToken.user_id).where(ToolhubToken.user_id == uid)) is not None


def linked_person(s: Session, person_id: int | None) -> Person | None:
    return (
        s.scalar(
            select(Person)
            .options(load_only(Person.public_id, Person.display_name, raiseload=True))
            .where(Person.id == person_id)
        )
        if person_id is not None
        else None
    )


def activity_summary(s: Session, person: Person | None) -> PersonActivitySummary | None:
    return (
        s.scalar(people_read.public_activities().where(PersonActivitySummary.person_id == person.id))
        if person is not None
        else None
    )


def export_claims(s: Session, owner: ColumnElement[bool]) -> Iterable[ToolAuthorClaim]:
    return s.execute(
        select(ToolAuthorClaim)
        .where(owner)
        .order_by(
            ToolAuthorClaim.tool_name,
            ToolAuthorClaim.author_name,
            ToolAuthorClaim.verification_method,
        )
    ).scalars()


def export_keys(s: Session, owner: ColumnElement[bool]) -> Iterable[ToolAuthorKey]:
    return s.execute(
        select(ToolAuthorKey)
        .options(
            load_only(
                ToolAuthorKey.key_id,
                ToolAuthorKey.algorithm,
                ToolAuthorKey.public_key,
                ToolAuthorKey.created_at,
                ToolAuthorKey.revoked_at,
                ToolAuthorKey.last_used_at,
                raiseload=True,
            )
        )
        .where(owner)
        .order_by(ToolAuthorKey.created_at, ToolAuthorKey.id)
    ).scalars()


def ownership_challenges(s: Session, uid: int) -> Iterable[ToolinfoControlChallenge]:
    return s.execute(
        select(ToolinfoControlChallenge)
        .where(ToolinfoControlChallenge.user_id == uid)
        .order_by(ToolinfoControlChallenge.created_at, ToolinfoControlChallenge.id)
    ).scalars()


def source_reports(s: Session, uid: int) -> Iterable[SourceAnalysisReport]:
    return s.execute(
        select(SourceAnalysisReport)
        .where(SourceAnalysisReport.user_id == uid)
        .order_by(SourceAnalysisReport.created_at, SourceAnalysisReport.id)
    ).scalars()


def subscriptions(s: Session, uid: int) -> Iterable[DigestSubscription]:
    return s.execute(
        select(DigestSubscription)
        .options(
            load_only(
                DigestSubscription.channel,
                DigestSubscription.cadence,
                DigestSubscription.language_code,
                DigestSubscription.wiki_domain,
                DigestSubscription.wiki_username,
                DigestSubscription.active,
                DigestSubscription.confirmed_at,
                DigestSubscription.created_at,
                raiseload=True,
            )
        )
        .where(DigestSubscription.user_id == uid)
        .order_by(DigestSubscription.created_at, DigestSubscription.id)
    ).scalars()


def claim_evidence(s: Session, person: Person | None) -> Iterable[ToolRelationshipEvidence]:
    return s.execute(
        select(ToolRelationshipEvidence)
        .options(
            load_only(
                ToolRelationshipEvidence.tool_name,
                ToolRelationshipEvidence.relationship_type,
                ToolRelationshipEvidence.source,
                ToolRelationshipEvidence.method,
                ToolRelationshipEvidence.verification_status,
                ToolRelationshipEvidence.confidence,
                ToolRelationshipEvidence.checked_at,
                ToolRelationshipEvidence.expires_at,
                raiseload=True,
            )
        )
        .where(
            ToolRelationshipEvidence.person_id == (person.id if person is not None else -1),
            ToolRelationshipEvidence.source == maintainer_index.SOURCE_AUTHOR_CLAIM,
            ToolRelationshipEvidence.withdrawn_at.is_(None),
        )
        .order_by(ToolRelationshipEvidence.tool_name, ToolRelationshipEvidence.method)
    ).scalars()


def delete_local_data(
    s: Session,
    uid: int,
    *,
    person_id: int | None,
    author_claim_owner: ColumnElement[bool],
    author_key_owner: ColumnElement[bool],
) -> tuple[dict[str, int], set[str]]:
    """Delete dependents before parents and report tools needing a projection refresh."""
    deleted: dict[str, int] = {}
    subscription_ids = select(DigestSubscription.id).where(DigestSubscription.user_id == uid)
    delivery_count = s.execute(
        select(func.count()).select_from(DigestDelivery).where(DigestDelivery.subscription_id.in_(subscription_ids))
    ).scalar_one()
    deleted["digestDeliveries"] = int(delivery_count)
    s.execute(delete(DigestDelivery).where(DigestDelivery.subscription_id.in_(subscription_ids)))
    subscription_count = s.execute(
        select(func.count()).select_from(DigestSubscription).where(DigestSubscription.user_id == uid)
    ).scalar_one()
    deleted["digestSubscriptions"] = int(subscription_count)
    s.execute(delete(DigestSubscription).where(DigestSubscription.user_id == uid))
    user_models: dict[
        str,
        type[
            Favorite
            | ToolList
            | ToolRecord
            | ToolOverlay
            | ActivityRow
            | CrawlerUrl
            | ToolEvent
            | ToolThanks
            | ToolMedia
            | SourceAnalysisReport
            | ToolinfoControlChallenge
        ],
    ] = {
        "favorites": Favorite,
        "lists": ToolList,
        "toolNew": ToolRecord,
        "toolOverlays": ToolOverlay,
        "activity": ActivityRow,
        "crawlerUrls": CrawlerUrl,
        "toolEvents": ToolEvent,
        "thanks": ToolThanks,
        "media": ToolMedia,
        "sourceAnalysisReports": SourceAnalysisReport,
        "ownershipChallenges": ToolinfoControlChallenge,
    }
    for key, model in user_models.items():
        count = s.execute(select(func.count()).select_from(model).where(model.user_id == uid)).scalar_one()
        deleted[key] = int(count)
        s.execute(delete(model).where(model.user_id == uid))
    health_count = s.execute(
        select(func.count()).select_from(ToolHealthTarget).where(ToolHealthTarget.created_by_user_id == uid)
    ).scalar_one()
    deleted["healthTargets"] = int(health_count)
    s.execute(delete(ToolHealthTarget).where(ToolHealthTarget.created_by_user_id == uid))
    author_claim_count = s.execute(
        select(func.count()).select_from(ToolAuthorClaim).where(author_claim_owner)
    ).scalar_one()
    deleted["authorClaims"] = int(author_claim_count)
    s.execute(delete(ToolAuthorClaim).where(author_claim_owner))
    author_key_count = s.execute(select(func.count()).select_from(ToolAuthorKey).where(author_key_owner)).scalar_one()
    deleted["authorKeys"] = int(author_key_count)
    s.execute(delete(ToolAuthorKey).where(author_key_owner))
    affected_tools = {
        row[0]
        for row in s.execute(
            select(ToolRelationshipEvidence.tool_name).where(
                ToolRelationshipEvidence.person_id == (person_id if person_id is not None else -1),
                ToolRelationshipEvidence.source == maintainer_index.SOURCE_AUTHOR_CLAIM,
            )
        ).all()
    }
    evidence_count = s.execute(
        select(func.count())
        .select_from(ToolRelationshipEvidence)
        .where(
            ToolRelationshipEvidence.person_id == (person_id if person_id is not None else -1),
            ToolRelationshipEvidence.source == maintainer_index.SOURCE_AUTHOR_CLAIM,
        )
    ).scalar_one()
    deleted["relationshipEvidence"] = int(evidence_count)
    s.execute(
        delete(ToolRelationshipEvidence).where(
            ToolRelationshipEvidence.person_id == (person_id if person_id is not None else -1),
            ToolRelationshipEvidence.source == maintainer_index.SOURCE_AUTHOR_CLAIM,
        )
    )
    profile_count = 0
    if person_id is not None:
        profile_count = int(
            s.execute(
                select(func.count()).select_from(PersonProfile).where(PersonProfile.person_id == person_id)
            ).scalar_one()
        )
        s.execute(delete(PersonProfile).where(PersonProfile.person_id == person_id))
    deleted["profile"] = profile_count
    return deleted, affected_tools

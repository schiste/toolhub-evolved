# SPDX-License-Identifier: GPL-3.0-or-later
"""Shared projections and visibility rules for the people index and directory."""

from __future__ import annotations

import hashlib
import unicodedata
from dataclasses import dataclass
from typing import TYPE_CHECKING, TypedDict

from sqlalchemy import LargeBinary, and_, cast, or_, select
from sqlalchemy.orm import load_only

from backend import people_policy
from backend.models import (
    Person,
    PersonActivitySummary,
    PersonIdentifier,
    PersonProfile,
    PersonReconciliationMapping,
    ToolPersonRelationship,
    ToolRelationshipEvidence,
    UnresolvedAttributionEvidence,
    utcnow,
)
from backend.sync import AUTHOR_CLAIM_UNVERIFIED, AUTHOR_CLAIM_VERIFIED, PUBLIC_PERSON_REL_VALUES

if TYPE_CHECKING:
    from datetime import datetime

    from sqlalchemy.orm import Session
    from sqlalchemy.sql import ColumnElement, Select


class PersonPayload(TypedDict):
    """Common profile fields before relationship or directory enrichment."""

    id: str
    slug: str
    canonicalPath: str
    displayName: str
    identityQuality: str
    identifiers: list[dict[str, object]]
    profile: dict[str, object]
    activity: dict[str, object]


class DirectorySummary(TypedDict):
    """Counts and ordered public roles for a directory candidate."""

    relationshipCount: int
    verifiedRelationshipCount: int
    evidenceCount: int
    bestConfidence: int
    types: list[str]
    verifiedTypes: list[str]
    toolCountsByType: dict[str, int]
    verifiedToolCountsByType: dict[str, int]


class DirectoryPerson(PersonPayload):
    """Person row with the directory's aggregate summaries."""

    relationshipSummary: DirectorySummary
    contributor: dict[str, object]


class _Page(TypedDict):
    count: int
    page: int
    pageSize: int
    pageCount: int
    nextPage: int | None
    previousPage: int | None


class DirectoryPage(_Page):
    """Public people search page."""

    results: list[DirectoryPerson]


IDENTIFIER_STABLE = "stable_id"
IDENTIFIER_HANDLE = "handle"
NS_TOOLHUB_USERNAME = "toolhub_username"
# Public Developer-account name (LDAP ``cn``), not the Unix shell login.
NS_TOOLFORGE_USERNAME = "toolforge_username"
NS_TOOLFORGE_SHELL_USERNAME = "toolforge_shell_username"
NS_WIKI_USERNAME = "wiki_username"
PUBLIC_ROLES = PUBLIC_PERSON_REL_VALUES
PUBLIC_HANDLE_NAMESPACES = (
    NS_TOOLHUB_USERNAME,
    NS_TOOLFORGE_USERNAME,
    NS_TOOLFORGE_SHELL_USERNAME,
    NS_WIKI_USERNAME,
)
TRUSTED_PUBLIC_HANDLE_SOURCES = (
    "evolved_author_claim",
    "toolhub_oauth",
    "toolhub_author_metadata",
    "toolforge_toolsadmin",
    "wikimedia_toolforge_bridge",
)
PERSON_SLUG_STEM_LENGTH = 72
PERSON_SLUG_SUFFIX_LENGTHS = (4, 6, 8, 12, 32)


@dataclass(frozen=True)
class PeopleDirectoryQuery:
    """Validated directory query passed from the HTTP boundary."""

    query: str = ""
    page: int = 1
    page_size: int = 24
    role: str = ""
    verification: str = ""
    activity: str = ""
    project: str = ""
    ordering: str = "relevance"
    contributor: bool = False
    public_ids: tuple[str, ...] = ()


def _clean(value: object, limit: int = 255) -> str:
    return str(value or "").strip()[:limit]


def _person_slug_stem(display_name: str) -> str:
    """Return a readable, Unicode-safe URL stem for one display name."""
    normalized = unicodedata.normalize("NFKC", _clean(display_name)).casefold()
    characters: list[str] = []
    pending_separator = False
    for character in normalized:
        if character.isalnum():
            if pending_separator and characters:
                characters.append("-")
            characters.append(character)
            pending_separator = False
        else:
            pending_separator = True
    return "".join(characters).strip("-")[:PERSON_SLUG_STEM_LENGTH].rstrip("-") or "person"


def person_slug_candidates(display_name: str, public_id: str) -> tuple[str, ...]:
    """Build deterministic candidates, extending the opaque suffix on collision."""
    stem = _person_slug_stem(display_name)
    opaque = "".join(character for character in _clean(public_id, 64).casefold() if character.isalnum())
    if not opaque:
        opaque = hashlib.sha256(_clean(public_id, 255).encode()).hexdigest()
    suffixes = [opaque[-length:] for length in PERSON_SLUG_SUFFIX_LENGTHS if len(opaque) >= length]
    if not suffixes:
        suffixes = [opaque]
    candidates = []
    for suffix in dict.fromkeys(suffixes):
        candidate_stem = stem[: 95 - len(suffix)].rstrip("-") or "person"
        candidates.append(f"{candidate_stem}-{suffix}")
    return tuple(candidates)


def canonical_person_slug(person: Person) -> str:
    """Read the persisted slug, with a deterministic compatibility fallback."""
    return _clean(person.public_slug, 96) or person_slug_candidates(person.display_name, person.public_id)[0]


def _normalized(value: object) -> str:
    return _clean(value).casefold()


def public_people() -> Select[Person]:
    """Identity and canonical URL fields used by public people views."""
    return select(Person).options(
        load_only(Person.public_id, Person.public_slug, Person.display_name, Person.identity_quality, raiseload=True)
    )


def public_profiles() -> Select[PersonProfile]:
    """Filter hidden profiles before reading profile text or links."""
    return (
        select(PersonProfile)
        .options(
            load_only(
                PersonProfile.bio,
                PersonProfile.avatar_url,
                PersonProfile.website_url,
                PersonProfile.location,
                PersonProfile.links,
                PersonProfile.visibility,
                raiseload=True,
            )
        )
        .where(PersonProfile.visibility == "public", cast(PersonProfile.visibility, LargeBinary) == b"public")
    )


def public_activities() -> Select[PersonActivitySummary]:
    """Fields consumed by activity_payload and the contributor summary."""
    return select(PersonActivitySummary).options(
        load_only(
            PersonActivitySummary.activity_status,
            PersonActivitySummary.contribution_count,
            PersonActivitySummary.recent_contribution_count,
            PersonActivitySummary.related_tool_count,
            PersonActivitySummary.verified_tool_count,
            PersonActivitySummary.last_contribution_at,
            PersonActivitySummary.computed_at,
            raiseload=True,
        )
    )


def public_relationships() -> Select[ToolPersonRelationship]:
    """Select grouping keys and the visible relationship fields."""
    return select(ToolPersonRelationship).options(
        load_only(
            ToolPersonRelationship.tool_name,
            ToolPersonRelationship.person_id,
            ToolPersonRelationship.relationship_type,
            ToolPersonRelationship.verification_status,
            ToolPersonRelationship.confidence,
            ToolPersonRelationship.evidence_count,
            ToolPersonRelationship.toolhub_canonical,
            raiseload=True,
        )
    )


def current_public_evidence(checked_at: datetime) -> Select[ToolRelationshipEvidence]:
    """Return current public evidence in stable display order, scoped further by each reader."""
    return (
        select(ToolRelationshipEvidence)
        .options(
            load_only(
                ToolRelationshipEvidence.tool_name,
                ToolRelationshipEvidence.person_id,
                ToolRelationshipEvidence.relationship_type,
                ToolRelationshipEvidence.source,
                ToolRelationshipEvidence.method,
                ToolRelationshipEvidence.observed_name,
                ToolRelationshipEvidence.verification_status,
                ToolRelationshipEvidence.confidence,
                ToolRelationshipEvidence.evidence_url,
                ToolRelationshipEvidence.checked_at,
                ToolRelationshipEvidence.expires_at,
                ToolRelationshipEvidence.evidence_key,
                raiseload=True,
            )
        )
        .where(
            ToolRelationshipEvidence.relationship_type.in_(PUBLIC_ROLES),
            ToolRelationshipEvidence.withdrawn_at.is_(None),
            ToolRelationshipEvidence.verification_status.in_((AUTHOR_CLAIM_VERIFIED, AUTHOR_CLAIM_UNVERIFIED)),
            or_(
                ToolRelationshipEvidence.expires_at.is_(None),
                ToolRelationshipEvidence.expires_at > checked_at,
            ),
        )
        .order_by(ToolRelationshipEvidence.checked_at.desc(), ToolRelationshipEvidence.id)
    )


def _current_relationship_clause(*, checked_at: datetime) -> ColumnElement[bool]:
    """Keep only relationships supported by evidence that is current now."""
    return and_(
        ToolPersonRelationship.verification_status.in_((AUTHOR_CLAIM_VERIFIED, AUTHOR_CLAIM_UNVERIFIED)),
        or_(
            ToolPersonRelationship.expires_at.is_(None),
            ToolPersonRelationship.expires_at > checked_at,
        ),
    )


def _current_unresolved_clause(*, checked_at: datetime) -> ColumnElement[bool]:
    """Keep audit-only attribution rows out of every public projection."""
    return and_(
        UnresolvedAttributionEvidence.withdrawn_at.is_(None),
        UnresolvedAttributionEvidence.verification_status.in_((AUTHOR_CLAIM_VERIFIED, AUTHOR_CLAIM_UNVERIFIED)),
        or_(
            UnresolvedAttributionEvidence.expires_at.is_(None),
            UnresolvedAttributionEvidence.expires_at > checked_at,
        ),
    )


def unique_public_handle_owners(
    s: Session,
    normalized_labels: set[str],
) -> dict[str, int]:
    """Resolve exact current handles only when one public person owns them."""
    if not normalized_labels:
        return {}
    rows = list(
        s.execute(
            select(PersonIdentifier.normalized_value, PersonIdentifier.person_id).where(
                PersonIdentifier.namespace.in_(PUBLIC_HANDLE_NAMESPACES),
                PersonIdentifier.normalized_value.in_(normalized_labels),
                PersonIdentifier.is_current.is_(True),
            )
        ).all()
    )
    public_ids = public_identity_ids(s, {person_id for _, person_id in rows})
    owners: dict[str, set[int]] = {}
    for label, person_id in rows:
        if person_id in public_ids:
            owners.setdefault(label, set()).add(person_id)
    return {label: next(iter(person_ids)) for label, person_ids in owners.items() if len(person_ids) == 1}


def _handle_labels(s: Session, person_ids: set[int]) -> set[str]:
    return set(
        s.scalars(
            select(PersonIdentifier.normalized_value).where(
                PersonIdentifier.person_id.in_(person_ids),
                PersonIdentifier.namespace.in_(PUBLIC_HANDLE_NAMESPACES),
                PersonIdentifier.is_current.is_(True),
            )
        )
    )


def _candidate_evidence(checked_at: datetime, *, summary_only: bool) -> Select[UnresolvedAttributionEvidence]:
    detail = (
        ()
        if summary_only
        else (
            UnresolvedAttributionEvidence.source,
            UnresolvedAttributionEvidence.method,
            UnresolvedAttributionEvidence.observed_label,
            UnresolvedAttributionEvidence.checked_at,
            UnresolvedAttributionEvidence.expires_at,
        )
    )
    return (
        select(UnresolvedAttributionEvidence)
        .options(
            load_only(
                UnresolvedAttributionEvidence.normalized_label,
                UnresolvedAttributionEvidence.tool_name,
                UnresolvedAttributionEvidence.relationship_type,
                UnresolvedAttributionEvidence.confidence,
                *detail,
                raiseload=True,
            )
        )
        .where(
            _current_unresolved_clause(checked_at=checked_at),
            UnresolvedAttributionEvidence.relationship_type.in_(PUBLIC_ROLES),
        )
    )


def person_candidates(s: Session, person_id: int, checked_at: datetime) -> Select[UnresolvedAttributionEvidence]:
    """Resolve the public handles once, before counting and paging candidate tools."""
    owners = unique_public_handle_owners(s, _handle_labels(s, {person_id}))
    labels = [label for label, owner in owners.items() if owner == person_id]
    # Keep the indexed lookup and the exact Python dictionary membership check
    # even when the database compares strings accent- or case-insensitively.
    label = UnresolvedAttributionEvidence.normalized_label
    return _candidate_evidence(checked_at, summary_only=False).where(
        label.in_(labels), cast(label, LargeBinary).in_([value.encode() for value in labels])
    )


def _current_candidate_attributions(
    s: Session,
    *,
    tool_name: str = "",
    person_ids: set[int] | None = None,
    checked_at: datetime | None = None,
) -> list[tuple[UnresolvedAttributionEvidence, int]]:
    """Bind current raw labels to unique handles for public display only.

    The unresolved rows remain the audit source of truth. Returning an owner id
    here neither creates an identity mapping nor promotes the relationship to
    verified; it only lets every current surface use one canonical person URL.
    """
    now = checked_at or utcnow()
    labels_for_people: set[str] | None = None
    if person_ids is not None:
        labels_for_people = _handle_labels(s, person_ids)
        if not labels_for_people:
            return []
    statement = _candidate_evidence(now, summary_only=person_ids is not None)
    if tool_name:
        statement = statement.where(UnresolvedAttributionEvidence.tool_name == tool_name)
    if labels_for_people is not None:
        statement = statement.where(UnresolvedAttributionEvidence.normalized_label.in_(labels_for_people))
    rows = list(s.execute(statement).scalars())
    owners = unique_public_handle_owners(s, {row.normalized_label for row in rows})
    return [
        (row, owners[row.normalized_label])
        for row in rows
        if row.normalized_label in owners and (person_ids is None or owners[row.normalized_label] in person_ids)
    ]


def activity_payload(row: PersonActivitySummary | None) -> dict[str, object]:
    if row is None:
        return {"status": "unknown"}
    return {
        "status": row.activity_status or "unknown",
        "contributionCount": row.contribution_count,
        "recentContributionCount": row.recent_contribution_count,
        "relatedToolCount": row.related_tool_count,
        "verifiedToolCount": row.verified_tool_count,
        "lastContributionAgeDays": (utcnow() - row.last_contribution_at).days if row.last_contribution_at else None,
        "computedAt": row.computed_at.isoformat(timespec="seconds") + "Z" if row.computed_at else "",
    }


def _identifiers_by_person(s: Session, person_ids: set[int]) -> dict[int, list[dict[str, object]]]:
    result: dict[int, list[dict[str, object]]] = {}
    rows = s.execute(
        select(
            PersonIdentifier.person_id,
            PersonIdentifier.namespace,
            PersonIdentifier.value,
            PersonIdentifier.identifier_kind,
        )
        .where(PersonIdentifier.person_id.in_(person_ids or {-1}), PersonIdentifier.is_current.is_(True))
        .order_by(PersonIdentifier.namespace, PersonIdentifier.value)
    )
    for row in rows:
        result.setdefault(row.person_id, []).append(
            {"namespace": row.namespace, "value": row.value, "kind": row.identifier_kind}
        )
    return result


def _public_identity_clause() -> ColumnElement[bool]:
    stable_identifier_people = select(PersonIdentifier.person_id).where(
        PersonIdentifier.is_current.is_(True),
        PersonIdentifier.identifier_kind == IDENTIFIER_STABLE,
    )
    identifier_people = select(PersonIdentifier.person_id).where(
        PersonIdentifier.is_current.is_(True),
        or_(
            PersonIdentifier.identifier_kind == IDENTIFIER_STABLE,
            and_(
                PersonIdentifier.identifier_kind == IDENTIFIER_HANDLE,
                PersonIdentifier.source.in_(TRUSTED_PUBLIC_HANDLE_SOURCES),
            ),
        ),
    )
    profile_people = select(PersonProfile.person_id)
    mapped_sources = select(PersonReconciliationMapping.source_person_id).where(
        PersonReconciliationMapping.source_person_id.is_not(None),
        PersonReconciliationMapping.source_person_id.not_in(stable_identifier_people),
        PersonReconciliationMapping.decision.in_(people_policy.APPLIED_IDENTITY_MAPPING_DECISIONS),
    )
    return and_(
        or_(Person.id.in_(identifier_people), Person.id.in_(profile_people)),
        Person.id.not_in(mapped_sources),
    )


def public_identity_ids(s: Session, person_ids: set[int] | None = None) -> set[int]:
    """Return identities safe to publish as people, based on current evidence."""
    statement = select(Person.id).where(_public_identity_clause())
    if person_ids is not None:
        statement = statement.where(Person.id.in_(person_ids or {-1}))
    return {row[0] for row in s.execute(statement).all()}


def _person_base_payload(
    person: Person,
    identifiers: list[dict[str, object]],
    profile: PersonProfile | None,
    activity: PersonActivitySummary | None,
) -> PersonPayload:
    identity_quality = (
        "stable"
        if any(identifier.get("kind") == IDENTIFIER_STABLE for identifier in identifiers)
        else (
            IDENTIFIER_HANDLE
            if any(identifier.get("kind") == IDENTIFIER_HANDLE for identifier in identifiers)
            else "profile"
        )
    )
    slug = canonical_person_slug(person)
    return {
        "id": person.public_id,
        "slug": slug,
        "canonicalPath": f"/people/{slug}",
        "displayName": person.display_name,
        "identityQuality": identity_quality,
        "identifiers": identifiers,
        "profile": {
            "bio": profile.bio,
            "avatarUrl": profile.avatar_url,
            "websiteUrl": profile.website_url,
            "location": profile.location,
            "links": profile.links if isinstance(profile.links, list) else [],
        }
        if profile is not None and profile.visibility == "public"
        else {},
        "activity": activity_payload(activity),
    }


def _current_verified_clause(*, checked_at: datetime) -> ColumnElement[bool]:
    return and_(
        ToolPersonRelationship.verification_status == AUTHOR_CLAIM_VERIFIED,
        or_(
            ToolPersonRelationship.expires_at.is_(None),
            ToolPersonRelationship.expires_at > checked_at,
        ),
    )

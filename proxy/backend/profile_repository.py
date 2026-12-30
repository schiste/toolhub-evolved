# SPDX-License-Identifier: GPL-3.0-or-later
"""Account-scoped profile, discovery and relationship reads."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

from sqlalchemy import select
from sqlalchemy.orm import load_only

from backend import people_index, wiki_user_script_edits
from backend.models import (
    CanonicalToolCache,
    CatalogCuration,
    CatalogToolProjection,
    PersonAccountBinding,
    PersonProfile,
    ToolAuthorClaim,
    ToolforgeAccountProjection,
    ToolforgeMembershipProjection,
    ToolPersonRelationship,
    UserScriptDirectoryEntry,
    utcnow,
)
from backend.sync import SOURCE_WIKI_USERSCRIPT

if TYPE_CHECKING:
    from sqlalchemy.orm import Session
    from sqlalchemy.sql import ColumnElement


def account_claims(session: Session, owner: ColumnElement[bool]) -> list[ToolAuthorClaim]:
    return list(
        session.execute(
            select(ToolAuthorClaim)
            .where(
                owner,
                ToolAuthorClaim.requested_relationship.in_(people_index.PUBLIC_ROLES),
            )
            .order_by(ToolAuthorClaim.updated_at.desc(), ToolAuthorClaim.id.desc())
        ).scalars()
    )


def person_relationships(session: Session, person_id: int) -> list[ToolPersonRelationship]:
    return list(
        session.execute(
            select(ToolPersonRelationship)
            .options(
                load_only(
                    ToolPersonRelationship.tool_name,
                    ToolPersonRelationship.relationship_type,
                    ToolPersonRelationship.verification_status,
                    ToolPersonRelationship.confidence,
                    ToolPersonRelationship.evidence_count,
                    raiseload=True,
                )
            )
            .where(
                ToolPersonRelationship.person_id == person_id,
                ToolPersonRelationship.relationship_type.in_(people_index.PUBLIC_ROLES),
            )
            .order_by(ToolPersonRelationship.tool_name, ToolPersonRelationship.relationship_type)
        ).scalars()
    )


def canonical_records(session: Session, names: list[str]) -> dict[str, dict[str, object]]:
    return {
        row.tool_name: row.record
        for row in session.execute(
            select(CanonicalToolCache.tool_name, CanonicalToolCache.record).where(
                CanonicalToolCache.tool_name.in_(names or {""})
            )
        )
        if isinstance(row.record, dict)
    }


def active_claims(session: Session, owner: ColumnElement[bool], names: list[str]) -> list[ToolAuthorClaim]:
    return list(
        session.execute(
            select(ToolAuthorClaim).where(
                owner,
                ToolAuthorClaim.revoked_at.is_(None),
                ToolAuthorClaim.tool_name.in_(names or {""}),
                ToolAuthorClaim.requested_relationship.in_(people_index.PUBLIC_ROLES),
            )
        ).scalars()
    )


def toolforge_accounts(session: Session, person_id: int) -> tuple[dict[str, str], dict[str, set[str]]]:
    developer_accounts = dict(
        session.execute(
            select(PersonAccountBinding.external_id, ToolforgeAccountProjection.uid)
            .join(
                ToolforgeAccountProjection,
                ToolforgeAccountProjection.uid_number == PersonAccountBinding.external_id,
            )
            .where(
                PersonAccountBinding.person_id == person_id,
                PersonAccountBinding.provider == "toolforge",
                PersonAccountBinding.status == "verified",
                PersonAccountBinding.revoked_at.is_(None),
                ToolforgeAccountProjection.disabled.is_(False),
            )
            .order_by(PersonAccountBinding.external_id)
        ).all()
    )
    project_developers: dict[str, set[str]] = {}
    if developer_accounts:
        memberships = session.execute(
            select(ToolforgeMembershipProjection.uid_number, ToolforgeMembershipProjection.tool_name)
            .where(ToolforgeMembershipProjection.uid_number.in_(developer_accounts))
            .order_by(ToolforgeMembershipProjection.tool_name, ToolforgeMembershipProjection.uid_number)
        ).all()
        for uid_number, project_name in memberships:
            project_developers.setdefault(project_name, set()).add(developer_accounts[uid_number])
    return developer_accounts, project_developers


def owned_scripts(session: Session, usernames: set[str], limit: int) -> list[UserScriptDirectoryEntry]:
    return list(
        session.execute(
            select(UserScriptDirectoryEntry)
            .options(
                load_only(
                    UserScriptDirectoryEntry.wiki,
                    UserScriptDirectoryEntry.owner,
                    UserScriptDirectoryEntry.basename,
                    raiseload=True,
                )
            )
            .where(UserScriptDirectoryEntry.owner.in_(usernames or {""}))
            .order_by(UserScriptDirectoryEntry.wiki, UserScriptDirectoryEntry.title)
            .limit(limit)
        ).scalars()
    )


def edited_script_names(session: Session, user_id: int, limit: int) -> list[str]:
    return list(
        session.execute(
            select(CatalogCuration.tool_name)
            .where(
                CatalogCuration.created_by_user_id == user_id,
                CatalogCuration.edit_kind == wiki_user_script_edits.OWNER_EDIT_KIND,
            )
            .distinct()
            .order_by(CatalogCuration.tool_name)
            .limit(limit)
        ).scalars()
    )


def script_records(
    session: Session, names: list[str]
) -> tuple[dict[str, CanonicalToolCache], dict[str, CatalogToolProjection]]:
    canonical_by_name = {
        row.tool_name: row
        for row in session.execute(
            select(CanonicalToolCache)
            .options(
                load_only(
                    CanonicalToolCache.tool_name,
                    CanonicalToolCache.record,
                    CanonicalToolCache.source_url,
                    raiseload=True,
                )
            )
            .where(
                CanonicalToolCache.tool_name.in_(names or {""}),
                CanonicalToolCache.source == SOURCE_WIKI_USERSCRIPT,
            )
        ).scalars()
    }
    projection_by_name = {
        row.tool_name: row
        for row in session.execute(
            select(CatalogToolProjection)
            .options(
                load_only(
                    CatalogToolProjection.tool_name,
                    CatalogToolProjection.projection_version,
                    CatalogToolProjection.effective_record,
                    CatalogToolProjection.provenance,
                    raiseload=True,
                )
            )
            .where(CatalogToolProjection.tool_name.in_(names or {""}))
        ).scalars()
    }
    return canonical_by_name, projection_by_name


def profile_for_person(session: Session, person_id: int) -> PersonProfile | None:
    return session.get(PersonProfile, person_id)


@dataclass(frozen=True)
class ProfileUpdate:
    """Validated public fields from one profile replacement."""

    bio: str
    avatar_url: str
    website_url: str
    location: str
    links: list[str]
    visibility: str


def replace_profile(
    session: Session, person_id: int, profile: PersonProfile | None, fields: ProfileUpdate
) -> PersonProfile:
    if profile is None:
        profile = PersonProfile(person_id=person_id)
        session.add(profile)
    profile.bio = fields.bio
    profile.avatar_url = fields.avatar_url
    profile.website_url = fields.website_url
    profile.location = fields.location
    profile.links = fields.links
    profile.visibility = fields.visibility
    profile.updated_at = utcnow()
    return profile

# SPDX-License-Identifier: GPL-3.0-or-later
"""Curation proposals and owner-restricted edit history."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

from sqlalchemy import select

from backend import wiki_user_script_edits
from backend.models import CanonicalToolCache, CatalogCuration, User, utcnow
from backend.sync import REVIEW_PENDING

if TYPE_CHECKING:
    from sqlalchemy.orm import Session


def by_id(s: Session, curation_id: int) -> CatalogCuration | None:
    return s.get(CatalogCuration, curation_id)


def editor(s: Session, user_id: int | None) -> User | None:
    return s.get(User, user_id)


def canonical(s: Session, clean_name: str) -> CanonicalToolCache | None:
    return s.get(CanonicalToolCache, clean_name)


@dataclass(frozen=True)
class Proposal:
    """Validated request data, bound to the authenticated editor."""

    name: str
    editor_id: int
    patch: dict[str, object]
    rationale: str


def propose(s: Session, proposal: Proposal) -> CatalogCuration:
    row = CatalogCuration(
        tool_name=proposal.name,
        created_by_user_id=proposal.editor_id,
        patch=proposal.patch,
        rationale=proposal.rationale,
        review_status=REVIEW_PENDING,
    )
    s.add(row)
    s.flush()
    return row


def propose_owner_edit(
    s: Session, proposal: Proposal, canonical: CanonicalToolCache, proof: dict[str, object]
) -> CatalogCuration:
    now = utcnow()
    owner_proof = dict(proof)
    owner_proof["verifiedAt"] = now.isoformat(timespec="seconds") + "Z"
    record = canonical.record if isinstance(canonical.record, dict) else {}
    base_values = {field: record.get(field) for field in proposal.patch}
    row = CatalogCuration(
        tool_name=proposal.name,
        created_by_user_id=proposal.editor_id,
        patch=proposal.patch,
        edit_kind=wiki_user_script_edits.OWNER_EDIT_KIND,
        owner_proof=owner_proof,
        base_values=base_values,
        base_source_values=dict(base_values),
        rationale=proposal.rationale,
        review_status=REVIEW_PENDING,
        created_at=now,
        modified_at=now,
    )
    s.add(row)
    s.flush()
    return row


def owner_history(s: Session, clean_name: str, user_id: int) -> list[CatalogCuration]:
    return list(
        s.execute(
            select(CatalogCuration)
            .where(
                CatalogCuration.tool_name == clean_name,
                CatalogCuration.created_by_user_id == user_id,
                CatalogCuration.edit_kind == wiki_user_script_edits.OWNER_EDIT_KIND,
                CatalogCuration.deleted_at.is_(None),
            )
            .order_by(CatalogCuration.created_at.desc(), CatalogCuration.id.desc())
            .limit(50)
        ).scalars()
    )

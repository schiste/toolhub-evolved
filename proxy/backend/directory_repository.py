# SPDX-License-Identifier: GPL-3.0-or-later
"""Directory reads preserve wiki-local ranking and cross-wiki tie breaking."""

from __future__ import annotations

from typing import TYPE_CHECKING

from sqlalchemy import ColumnElement, func, select

from backend import userscript_projection as projection
from backend.models import UserScriptDirectoryEntry, UserScriptDirectoryMember

if TYPE_CHECKING:
    from collections.abc import Iterable

    from sqlalchemy.orm import InstrumentedAttribute, Session


def page(
    s: Session, *, tier: str, wiki: str, owner: str, window: tuple[int, int]
) -> tuple[int, Iterable[UserScriptDirectoryEntry]]:
    limit, offset = window
    where = [UserScriptDirectoryEntry.tier == tier]
    if wiki:
        where.append(UserScriptDirectoryEntry.wiki == wiki)
    if owner:
        where.append(UserScriptDirectoryEntry.owner == owner)
    order: list[ColumnElement[int] | InstrumentedAttribute[int]] = (
        [UserScriptDirectoryEntry.position]
        if wiki
        else [
            UserScriptDirectoryEntry.demand.desc(),
            # A tiebreak so paging is stable rather than merely sorted, and
            # `id` rather than anything meaningful because the index has to
            # carry it: (wiki, title) is 3068 bytes under utf8mb4 and puts
            # the key over MariaDB's limit. Descending like `demand`, since
            # one index is scanned in one direction and mixing the two would
            # put a filesort over the whole tier in front of every page.
            # Which row wins a tie is arbitrary either way -- what matters
            # is that it wins it the same way on every page of one reading.
            UserScriptDirectoryEntry.id.desc(),
        ]
    )
    total = int(s.execute(select(func.count(UserScriptDirectoryEntry.id)).where(*where)).scalar() or 0)
    rows = s.execute(
        select(UserScriptDirectoryEntry).where(*where).order_by(*order).limit(limit).offset(offset)
    ).scalars()
    return total, rows


def resolve(
    s: Session, script_id: int, wiki: str, title: str
) -> tuple[UserScriptDirectoryEntry | None, UserScriptDirectoryMember | None]:
    """Find the entry a caller named, or the member row explaining why there is none.

    Two ways in, and the identity is the better one. A title is what a reader
    has to hand, but it moves: a page renamed on the wiki is a different title
    for the same script, and a title reused after a deletion is the same title
    for a different one. The id is neither.
    """
    where_entry: tuple[ColumnElement[bool], ...]
    where_member: tuple[ColumnElement[bool], ...]
    if script_id:
        where_entry = (UserScriptDirectoryEntry.script_id == script_id,)
        where_member = (UserScriptDirectoryMember.script_id == script_id,)
    else:
        where_entry = (UserScriptDirectoryEntry.wiki == wiki, UserScriptDirectoryEntry.title == title)
        where_member = (UserScriptDirectoryMember.wiki == wiki, UserScriptDirectoryMember.title == title)
    row = s.execute(select(UserScriptDirectoryEntry).where(*where_entry)).scalars().first()
    if row is not None:
        return (row, None)
    # A page can be real and still have no entry: it folded onto another script.
    # Saying which one is more useful than a bare 404.
    return (None, s.execute(select(UserScriptDirectoryMember).where(*where_member)).scalars().first())


def members(s: Session, wiki: str, title: str) -> Iterable[UserScriptDirectoryMember]:
    return s.execute(
        select(UserScriptDirectoryMember)
        .where(
            UserScriptDirectoryMember.wiki == wiki,
            UserScriptDirectoryMember.origin_title == title,
            UserScriptDirectoryMember.relation != projection.RELATION_ORIGINAL,
        )
        .order_by(UserScriptDirectoryMember.relation, UserScriptDirectoryMember.title)
    ).scalars()

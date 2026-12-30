# SPDX-License-Identifier: GPL-3.0-or-later
# cspell:words favourite favourites favourited unfavorited unfavourited
"""Pure activity visibility rules using a caller-supplied publication allowlist."""

from __future__ import annotations

import re
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from collections.abc import Container

# Upstream Toolhub spells the list content type "toollist"; Evolved rows spell
# it "list".  Both reach these feeds, so both have to be recognized.
LIST_OBJECT_KEYS = {"list", "lists", "toollist", "toollists", "tool_list", "tool_lists"}
SYNC_OFFICIAL = "official"
PRIVATE_OBJECT_KEYS = {"favorite", "favorites", "favourite", "favourites", "user_favorite", "user_favourite"}
PRIVATE_ACTION_KEYS = {
    "favorited",
    "favourited",
    "unfavorited",
    "unfavourited",
    "favorite_removed",
    "favourite_removed",
    "favorite_retried",
    "favorite_retry_failed",
    "favorite_discarded",
}
_NON_WORD_CHARS = re.compile(r"[^a-z0-9]+")


def _key(value: object) -> str:
    return _NON_WORD_CHARS.sub("_", str(value or "").strip().lower()).strip("_")


def _target_type(row: dict[str, object]) -> object:
    target = row.get("target")
    return target.get("type") if isinstance(target, dict) else None


def _content_id(row: dict[str, object]) -> str:
    target = row.get("target")
    identifier = target.get("id") if isinstance(target, dict) else None
    if identifier is None:
        identifier = row.get("content_id")
    return "" if identifier is None else str(identifier).strip()


def _object_keys(row: dict) -> set[str]:
    return {_key(row.get("content_type")), _key(row.get("object_type")), _key(_target_type(row))}


def is_private_list_activity(row: object, published: Container[str]) -> bool:
    """Return whether one list activity row names a list the public cannot see.

    Toolhub's recent-changes feed reports revisions for *every* list, including
    unpublished ones, so a row's own fields never say whether its list is
    public.  The decision is therefore made against a positive allowlist and
    fails closed: a list nobody can confirm as published stays out of the feed.

    Evolved's own rows are decided without the replica.  Evolved always writes
    lists upstream as published, so an officially-synced row is public by
    construction, while a local fallback describes a list that was never
    published anywhere.  Those rows also carry a local client id rather than an
    official list id, which the replica allowlist could never match.
    """
    if not isinstance(row, dict):
        return False
    object_keys = _object_keys(row)
    if not object_keys & LIST_OBJECT_KEYS:
        return False
    official_status = row.get("officialStatus")
    if row.get("_evolved") is True or official_status is not None:
        return official_status != SYNC_OFFICIAL
    content_id = _content_id(row)
    if not content_id:
        return True
    return content_id not in published


def is_private_preference_activity(row: object) -> bool:
    """Return whether one activity row reveals a favorite preference."""
    if not isinstance(row, dict):
        return False
    object_keys = _object_keys(row)
    if any(key in PRIVATE_OBJECT_KEYS or "favorite" in key or "favourite" in key for key in object_keys if key):
        return True
    action_keys = {_key(row.get("action")), _key(row.get("comment"))}
    for key in action_keys:
        if key in PRIVATE_ACTION_KEYS:
            return True
        preference_word = "favorite" in key or "favourite" in key
        preference_action = any(
            token in key for token in ("add", "remove", "favorited", "favourited", "unfavorited", "unfavourited")
        )
        if preference_word and preference_action:
            return True
    return False


def is_private_activity(row: object, published: Container[str]) -> bool:
    """Return whether one activity row must stay out of every shared feed."""
    if isinstance(row, dict):
        statuses = {_key(row.get(key)) for key in ("officialStatus", "official_status", "syncStatus", "sync_status")}
        if statuses & {"local_draft", "local_fallback", "sync_error", "discarded"} or "source_analysis" in _object_keys(
            row
        ):
            return True
    return is_private_preference_activity(row) or is_private_list_activity(row, published)


def public_activity_rows(rows: object, published: Container[str]) -> list[dict[str, object]]:
    """Return shared feed rows whose visibility is confirmed by the caller."""
    if not isinstance(rows, list):
        return []
    return [row for row in rows if isinstance(row, dict) and not is_private_activity(row, published)]

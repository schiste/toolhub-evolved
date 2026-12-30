# SPDX-License-Identifier: GPL-3.0-or-later
# cspell:words favourite favourites favourited unfavorited unfavourited
"""Public-feed privacy rules for user preference and list activity."""

from __future__ import annotations

import json
from typing import TYPE_CHECKING
from urllib.parse import urlparse

from backend import activity_policy, json_boundary
from backend.failure_reporting import report_failure

if TYPE_CHECKING:
    from collections.abc import Container

PUBLIC_ACTIVITY_PATHS = {"/api/recent", "/api/auditlogs"}
LIST_OBJECT_KEYS = activity_policy.LIST_OBJECT_KEYS
PRIVATE_ACTION_KEYS = activity_policy.PRIVATE_ACTION_KEYS
PRIVATE_OBJECT_KEYS = activity_policy.PRIVATE_OBJECT_KEYS
SYNC_OFFICIAL = activity_policy.SYNC_OFFICIAL
is_private_preference_activity = activity_policy.is_private_preference_activity


def _published_list_ids() -> frozenset[str]:
    """Return the allowlist, or an empty one when the replica cannot be read."""
    try:
        from backend import catalog_read  # noqa: PLC0415 - deferred; keeps this module import-light

        return catalog_read.published_list_ids()
    except Exception:  # noqa: BLE001 - an unreadable replica must fail closed, not leak
        report_failure("activity_privacy.published_list_ids")
        return frozenset()


class _PublishedListCache:
    """One batch's view of the allowlist, read from the replica at most once.

    Reading it parses every locally cached `/api/lists/` page, so a feed of
    fifty rows must not repeat that work fifty times.
    """

    __slots__ = ("_ids",)

    def __init__(self) -> None:
        self._ids: frozenset[str] | None = None

    def __contains__(self, list_id: object) -> bool:
        if self._ids is None:
            self._ids = _published_list_ids()
        return list_id in self._ids


def _allowlist(published: Container[str] | None) -> Container[str]:
    return _PublishedListCache() if published is None else published


def is_private_list_activity(row: object, published: Container[str] | None = None) -> bool:
    """Check a single list activity, reading the replica only when necessary."""
    return activity_policy.is_private_list_activity(row, _allowlist(published))


def is_private_activity(row: object, published: Container[str] | None = None) -> bool:
    """Return whether one activity row must stay out of every shared feed."""
    return activity_policy.is_private_activity(row, _allowlist(published))


def public_activity_rows(rows: object, published: Container[str] | None = None) -> list[dict[str, object]]:
    """Return dictionary rows that are safe for shared activity surfaces.

    Callers that already hold the published-list allowlist pass it in; the rest
    get a lazy one that reads the replica only if a list row turns up.
    """
    return activity_policy.public_activity_rows(rows, _allowlist(published))


def _filtered_json(payload: bytes, keys: tuple[str, ...]) -> bytes:
    data = json_boundary.redaction_object(payload)
    if data is None:
        return payload
    changed = False
    for key in keys:
        rows = data.get(key)
        if not isinstance(rows, list):
            continue
        public = public_activity_rows(rows)
        if len(public) != len(rows):
            data[key] = public
            changed = True
    return json.dumps(data, separators=(",", ":"), ensure_ascii=False).encode() if changed else payload


def sanitize_public_api_payload(url: str, payload: bytes) -> bytes:
    """Strip private preferences from public Toolhub activity responses."""
    if urlparse(url).path.rstrip("/") not in PUBLIC_ACTIVITY_PATHS:
        return payload
    return _filtered_json(payload, ("results",))


def sanitize_overlay_payload(payload: bytes) -> bytes:
    """Strip private preferences from legacy shared overlay feed arrays."""
    return _filtered_json(payload, ("revisions", "auditlogs"))

# SPDX-License-Identifier: GPL-3.0-or-later
"""Decide local persistence and strip transport-only fields from tool patches."""

from collections.abc import Callable
from typing import Literal

MAX_DESCRIPTION = 5000
MAX_URL = 2000

META_KEYS = {
    "source",
    "syncStatus",
    "syncLabel",
    "lastSyncedAt",
    "lastError",
    "createdByUserId",
    "created_by_user_id",
    "deletedAt",
    "deleted_at",
    "officialId",
    "officialName",
    "visibility",
    "toolhubResponse",
    "validationErrors",
    "viewerOwned",
    "baseRevision",
    "fieldStatuses",
    "reviewStatus",
}


CANONICAL_TOOL_KEYS = {"name", "origin"}


def data_patch(patch: dict) -> dict:
    """Remove lifecycle metadata before merging a local overlay into a tool."""
    return {k: v for k, v in patch.items() if k not in META_KEYS and k not in CANONICAL_TOOL_KEYS}


def persistence(*, succeeded: bool, can_fallback: Callable[[], bool]) -> Literal["official", "fallback", "reject"]:
    """Check local permissions only if the official write failed."""
    if succeeded:
        return "official"
    return "fallback" if can_fallback() else "reject"

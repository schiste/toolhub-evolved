# SPDX-License-Identifier: GPL-3.0-or-later
"""Decode persisted JSON at the boundary between the cache and its readers."""

from backend import json_boundary


def decode(raw: str | bytes) -> object:
    """Read required JSON, including top-level lists, preserving decoding errors."""
    text = raw.decode("utf-8") if isinstance(raw, bytes) else raw
    return json_boundary.decode(text)


def object_payload(raw: str | bytes, *, lists: tuple[str, ...] = ()) -> dict[str, object] | None:
    """Treat an unusable optional cache object as a miss, never as an empty result."""
    try:
        value = decode(raw)
    except (ValueError, TypeError, RecursionError):
        return None
    if not isinstance(value, dict) or not all(isinstance(value.get(key), list) for key in lists):
        return None
    return value


def result_rows(raw: str | bytes) -> list[dict[str, object]]:
    """Read only object rows from a cached collection page."""
    value = object_payload(raw)
    rows = value.get("results") if value is not None else None
    return [row for row in rows if isinstance(row, dict)] if isinstance(rows, list) else []

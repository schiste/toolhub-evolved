# SPDX-License-Identifier: GPL-3.0-or-later
"""Decode persisted JSON at the boundary between the cache and its readers."""

import hashlib
import json
from typing import NamedTuple

from backend import json_boundary


class PreparedJSON(NamedTuple):
    """Immutable public representation, independent of request headers or session."""

    body: bytes
    etag: str

    def document(self) -> dict[str, object]:
        """Return a private copy for callers that require the original mapping."""
        value = decode(self.body)
        if not isinstance(value, dict):
            message = "Expected a JSON object"
            raise TypeError(message)
        return value


def prepare(payload: dict[str, object]) -> PreparedJSON:
    """Encode and validate public responses once per cache fill."""
    body = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return PreparedJSON(body, f'"{hashlib.sha256(body).hexdigest()}"')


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

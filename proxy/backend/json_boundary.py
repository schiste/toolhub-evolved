# SPDX-License-Identifier: GPL-3.0-or-later
"""Decode JSON to an unknown value until the owning reader checks its schema."""

import json
import math


def _finite(text: str) -> float:
    value = float(text)
    if not math.isfinite(value):
        msg = "non-finite number in JSON"
        raise ValueError(msg)
    return value


def decode(raw: str | bytes) -> object:
    """Keep syntax and encoding failures distinct from downstream schema errors."""
    try:
        return json.loads(raw, parse_float=_finite, parse_constant=_finite)
    except (json.JSONDecodeError, UnicodeDecodeError):
        raise
    except (ValueError, RecursionError) as exc:
        # Oversized integers and excessive nesting otherwise bypass JSON handlers.
        msg = "JSON number or nesting exceeds supported limits"
        raise json.JSONDecodeError(msg, "", 0) from exc


def optional_object(raw: str) -> dict[str, object] | None:
    """Ignore malformed documents and non-object roots."""
    try:
        value = decode(raw)
    except json.JSONDecodeError:
        return None
    return value if isinstance(value, dict) else None


def redaction_object(raw: bytes) -> dict[str, object] | None:
    """Even legacy documents with non-finite numbers need private rows removed."""
    try:
        value: object = json.loads(raw)
    except (ValueError, TypeError):
        return None
    return value if isinstance(value, dict) else None

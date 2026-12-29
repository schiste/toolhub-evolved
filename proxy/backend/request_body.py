# SPDX-License-Identifier: GPL-3.0-or-later
"""Decode Flask JSON once and narrow before passing values to route validators."""

from flask import request


def json_value() -> object:
    """Keep scalar and array payloads available to the overlay key validators."""
    return request.get_json(silent=True)


def json_object() -> dict[str, object] | None:
    """Return only object bodies. Each route owns its public rejection response."""
    value = json_value()
    return value if isinstance(value, dict) else None

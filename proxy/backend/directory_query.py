# SPDX-License-Identifier: GPL-3.0-or-later
"""Shared public directory query rules and pagination links."""

from urllib.parse import urlencode

from flask import request

from backend.sync import clean_int


class InvalidDirectoryQueryError(ValueError):
    """Raised when a public directory parameter is invalid."""


def positive(name: str, default: int, *, maximum: int | None = None) -> int:
    raw = request.args.get(name)
    if raw in (None, ""):
        return default
    value = clean_int(raw)
    if value is None or value < 1:
        message = f"{name} must be a positive integer"
        raise InvalidDirectoryQueryError(message)
    return min(value, maximum) if maximum is not None else value


def choice(name: str, allowed: set[str], default: str = "") -> str:
    value = str(request.args.get(name) or default).strip()
    if value and value not in allowed:
        message = f"unsupported {name}"
        raise InvalidDirectoryQueryError(message)
    return value


def page_url(page: object, *, legacy_limit: bool = False, person_tools: bool = False) -> str | None:
    if page is None:
        return None
    if isinstance(page, bool) or not isinstance(page, int):
        message = "Expected an integer person tool page" if person_tools else "Expected an integer community page"
        raise TypeError(message)
    args = request.args.to_dict(flat=True)
    if legacy_limit:
        legacy_size = args.pop("limit", None)
        if legacy_size and "page_size" not in args:
            args["page_size"] = legacy_size
    args["tool_page" if person_tools else "page"] = str(page)
    return f"{request.path}?{urlencode(args)}"

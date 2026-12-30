# SPDX-License-Identifier: GPL-3.0-or-later
"""Translate authenticated web intents to shared resource reservations."""

from collections.abc import Callable
from functools import wraps
from typing import ParamSpec

from flask import Response, jsonify, request

from backend import db
from backend.mutation_lease import MutationConflictError, hold
from backend.request_body import json_value
from backend.security import current_user_id
from backend.v1_policy import MAX_ITEMS

_P = ParamSpec("_P")


def _resources(uid: int, family: str) -> set[str]:
    args = request.view_args or {}
    collection = args.get("key") if family == "overlay" else family
    if collection in {"toolEdits", "toolNew", "toolAnnos"}:
        collection = "tools"
    # Unknown overlay keys must not allocate unbounded or attacker-chosen keys.
    if collection not in {"tools", "lists", "favorites", "crawlerUrls"}:
        collection = "feed"
    keys = {f"account:{uid}:{collection}"}
    if collection == "lists":
        # List IDs are globally unique, including on an overlay replacement.
        data = json_value()
        if family == "overlay" and isinstance(data, list):
            ids = [item.get("id") for item in data[:MAX_ITEMS] if isinstance(item, dict)]
        elif isinstance(data, dict):
            ids = [data.get("clientId") or data.get("client_id") or data.get("id")]
        else:
            ids = []
        keys.update("list:" + value[:64] for value in ids if isinstance(value, str))
        if family != "overlay":
            keys.update("list:" + value.strip()[:64] for value in ids if isinstance(value, str))
            if "list_id" in args:
                keys.add("list:" + f"demo-official-{args['list_id']}-{uid}"[:64])
    return keys


def serialize_write(family: str) -> Callable[[Callable[_P, Response]], Callable[_P, Response]]:
    """Run after authentication and CSRF validation, before reading mutable state."""

    def decorate(fn: Callable[_P, Response]) -> Callable[_P, Response]:
        @wraps(fn)
        def guarded(*args: _P.args, **kwargs: _P.kwargs) -> Response:
            uid = current_user_id()
            assert uid is not None  # noqa: S101 - write_guard ran first
            try:
                with hold(db.session_scope, _resources(uid, family)):
                    return fn(*args, **kwargs)
            except MutationConflictError:
                response = jsonify({"error": "conflicting write, refresh before retrying"})
                response.status_code = 409
                return response

        return guarded

    return decorate

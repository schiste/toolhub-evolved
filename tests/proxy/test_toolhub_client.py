# SPDX-License-Identifier: GPL-3.0-or-later
"""Small direct-unit coverage for backend.toolhub helpers not exercised elsewhere."""

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "proxy"))

from backend import toolhub  # noqa: E402


def test_wikimedia_global_user_id_skips_blank_uid_and_falls_through_to_empty():
    # The matching identity is found (provider "wikimedia"), but its uid is
    # blank, so the loop must continue past it rather than returning early,
    # and finish with the trailing "" when nothing else matches either.
    profile = {
        "social_auth": [
            {"provider": "wikimedia", "uid": "   "},
            {"provider": "other", "uid": "999"},
        ]
    }
    assert toolhub.wikimedia_global_user_id(profile) == ""


def test_invalid_official_json_fails_before_network_io(monkeypatch):
    import pytest

    def unexpected_request(*args, **kwargs):
        pytest.fail("invalid body reached the network")

    monkeypatch.setattr(toolhub.requests, "request", unexpected_request)
    cycle = []
    cycle.append(cycle)
    for payload in ({"nested": [object()]}, {1: "not a string key"}, float("inf"), cycle):
        with pytest.raises(ValueError, match="JSON"):
            toolhub.request_with_token("POST", "/api/tools/", access_token="test", json=payload)


def test_official_json_preserves_valid_nested_values(monkeypatch):
    from types import SimpleNamespace

    payload = {"nested": (True, None, [1, 1.5, "ok"])}
    captured = {}

    def send(*args, **kwargs):
        captured.update(kwargs)
        return SimpleNamespace(status_code=204, close=lambda: None)

    monkeypatch.setattr(toolhub.requests, "request", send)
    assert toolhub.request_with_token("POST", "/api/tools/", access_token="test", json=payload)[1] == 204
    assert captured["json"] == payload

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


def test_bearer_paths_reject_unsupported_endpoints_before_transport(monkeypatch):
    import pytest

    def unexpected_request(*args, **kwargs):
        pytest.fail("unvalidated destination reached transport")

    monkeypatch.setattr(toolhub.requests, "request", unexpected_request)
    for method, path in (
        ("GET", "/api/admin/"),
        ("DELETE", "/api/users/12/"),
        ("GET", "/api/users/x/"),
        ("PUT", "/api/tools/./"),
        ("PUT", "/api/tools/../"),
        ("PUT", "/api/tools/%2e%2e/"),
        ("PUT", "/api/tools/%252f/"),
        ("PUT", "/api/tools/a/b/"),
        ("PUT", "/api/tools/a?b/"),
        ("PUT", "/api/tools/a#b/"),
        ("PUT", "/api/tools/a\\b/"),
        ("PUT", "/api/tools/a\nb/"),
        ("PUT", "/api/lists/not-numeric/"),
        ("POST", "//api/tools/"),
        ("GET", "https://example.org/api/user/"),
    ):
        with pytest.raises(ValueError, match="official API calls"):
            toolhub.request_with_token(method, path, access_token="test")


def test_bearer_requests_use_the_configured_origin_and_one_encoded_component(monkeypatch):
    from types import SimpleNamespace

    monkeypatch.setenv("TOOLHUB_API_BASE", "https://toolhub.example:8443/")
    sent = []

    def send(method, url, **kwargs):
        sent.append((method, url))
        assert kwargs["allow_redirects"] is False
        return SimpleNamespace(status_code=204, close=lambda: None)

    monkeypatch.setattr(toolhub.requests, "request", send)
    for method, path in (
        ("GET", "/api/user/"),
        ("GET", "/api/users/123/"),
        ("POST", "/api/tools/"),
        ("PUT", "/api/tools/tést-2/"),
        ("DELETE", "/api/tools/alpha/"),
        ("PUT", "/api/tools/a.b/annotations/"),
        ("POST", "/api/lists/"),
        ("PUT", "/api/lists/4/"),
        ("DELETE", "/api/lists/5/"),
        ("POST", "/api/user/favorites/"),
        ("DELETE", "/api/user/favorites/my_tool/"),
        ("POST", "/api/crawler/urls/"),
        ("DELETE", "/api/crawler/urls/6/"),
    ):
        toolhub.request_with_token(method, path, access_token="test")
        assert sent[-1] == (method, "https://toolhub.example:8443" + path.replace("é", "%C3%A9"))


def test_bearer_redirects_are_closed_and_never_report_success(monkeypatch):
    from types import SimpleNamespace

    import pytest

    closed = []
    response = SimpleNamespace(status_code=307, ok=True, json=lambda: {}, close=lambda: closed.append(True))
    monkeypatch.setattr(toolhub.requests, "request", lambda *args, **kwargs: response)
    with pytest.raises(toolhub.ToolhubAPIError) as failure:
        toolhub.request_with_token("GET", "/api/user/", access_token="test")
    assert failure.value.status_code == 502
    assert closed == [True]


def test_bearer_base_must_be_an_https_origin(monkeypatch):
    import pytest

    def unexpected_request(*args, **kwargs):
        pytest.fail("unsafe configured origin reached transport")

    monkeypatch.setattr(toolhub.requests, "request", unexpected_request)
    for base in ("http://example.org", "https://user@example.org", "https://example.org/path", "https://example.org?q"):
        monkeypatch.setenv("TOOLHUB_API_BASE", base)
        with pytest.raises(ValueError, match="origin"):
            toolhub.request_with_token("GET", "/api/user/", access_token="test")

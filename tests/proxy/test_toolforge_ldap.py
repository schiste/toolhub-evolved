# SPDX-License-Identifier: GPL-3.0-or-later
"""Validate the terminal LDAP result before publishing a Toolforge generation."""

import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "proxy"))

import toolforge_account_sync as sync  # noqa: E402
from backend import ldap_client  # noqa: E402


def read_entries(result, entries):
    standard = SimpleNamespace(paged_search=lambda *args, **kwargs: iter(entries))
    connection = SimpleNamespace(extend=SimpleNamespace(standard=standard), result=result)
    return sync._paged_entries(connection, "base", "query", ["uid"])


@pytest.mark.parametrize("result", [None, {}, {"result": False}, {"result": "0"}, {"result": 3}])
def test_search_requires_an_explicit_success_even_without_rows(result):
    with pytest.raises(sync.ToolforgeAccountSyncError, match="incomplete"):
        read_entries(result, [])


@pytest.mark.parametrize("entry", [{"type": "searchResEntry"}, {"type": "searchResEntry", "attributes": []}])
def test_one_malformed_entry_invalidates_the_entire_search(entry):
    valid = {"type": "searchResEntry", "attributes": {"uid": "first"}}
    with pytest.raises(sync.ToolforgeAccountSyncError, match="attributes"):
        read_entries({"result": 0}, [valid, entry])


def test_successful_search_preserves_entries_and_ignores_non_entry_controls():
    entries = [
        {"type": "searchResEntry", "attributes": {"uid": ["one"]}},
        {"type": "searchResDone"},
        {"type": "searchResEntry", "attributes": {"uid": ["two"]}},
    ]
    assert read_entries({"result": 0}, entries) == [{"uid": ["one"]}, {"uid": ["two"]}]
    assert read_entries({"result": 0}, []) == []


def test_directory_driver_is_required_for_live_sync(monkeypatch):
    monkeypatch.setattr(ldap_client, "Connection", None)
    with pytest.raises(sync.ToolforgeAccountSyncError, match="unavailable"):
        sync.load_ldap_rows()

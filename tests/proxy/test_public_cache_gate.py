# SPDX-License-Identifier: GPL-3.0-or-later
"""Negative and positive controls for public response freshness."""

from pathlib import Path
from runpy import run_path

violations = run_path(str(Path(__file__).parents[2] / "tools/check_public_cache.py"))["violations"]


def test_unlocked_publication_after_a_locked_lookup_fails():
    source = "def prepared():\n with home_memory.lock:\n  lookup()\n return build()"
    assert list(violations("home_payload", source))[0][0] == 4
    assert not list(violations("home_payload", source.replace(" return", "  return")))
    assert list(violations("api_cache", "def put_success(): store()"))
    assert not list(violations("api_cache", "def put_success(): _drop_home(s)"))


def test_pending_policy_is_explicit():
    source = "def v1_tool_summaries(): return common.public_json_response(read.cache_meta)"
    assert list(violations("v1_tools", source))
    assert not list(violations("v1_tools", source[:-1] + ", max_age=0 if pending else 300)"))

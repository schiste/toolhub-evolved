# SPDX-License-Identifier: GPL-3.0-or-later
"""Regression checks for per-limit cache keys and wall-clock expiry."""

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from tools.check_facet_cache import violations


def test_real_facet_cache():
    assert not list(violations((ROOT / "proxy/backend/v1_facets.py").read_text(encoding="utf-8")))


def test_rejects_limit_keys_and_wall_clock():
    issues = list(violations("""
def cached_facet_values(field, *, limit):
    clamped = max(1, min(500, limit))
    key = field, clamped
    _value_cache[key] = (time(), values)
    return _value_cache.get((field, limit))

def cached_coverage():
    return time.time()
"""))
    assert sorted(line for line, _ in issues) == [5, 5, 6, 9]


def test_accepts_slicing_a_single_field_prefix():
    assert not list(violations("""
def cached_facet_values(field, *, limit):
    values = _value_cache[field].read(monotonic())
    return {"values": [dict(row) for row in values[:limit]]}
"""))

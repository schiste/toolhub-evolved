# SPDX-License-Identifier: GPL-3.0-or-later
"""Regression examples for the catalog read gate."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from tools.check_catalog_queries import violations


def test_repeated_queries_and_local_wrappers(tmp_path):
    path = tmp_path / "recent_owners.py"
    path.write_text("""def lookup(session, name):
    return session.get(Tool, name)
def load(s, names):
    for name in names:
        s.execute(select(Tool).where(Tool.id == name))
    while s.scalar(stmt):
        break
    a = [lookup(s, n) for n in names]
    b = {_cached_owner(n) for n in names}
    c = {n: repository.canonical_tool(s, n) for n in names}
    d = (n for x in names for n in s.scalars(stmt))
    return [n for n in names if s.query(Tool)]
""")
    assert len(violations(path)) == 7


def test_one_shot_queries_and_mutations(tmp_path):
    path = tmp_path / "recent_owners.py"
    path.write_text("""def load(s, names):
    by_id = {row.id: row for row in s.scalars(select(Tool).where(Tool.id.in_(names)))}
    for owner in s.execute(stmt):
        s.get(Cache, owner, with_for_update=True).error = 'failed'
    return [by_id.get(name) for name in names]
""")
    assert violations(path) == []


def test_only_a_matching_batch_slice_passes(tmp_path):
    path = tmp_path / "discovery_repository.py"
    path.write_text("""SIZE = 100
STEP = 1
for start in range(0, len(names), SIZE):
    fetch(s, names[start:start + SIZE])
    fetch(s, names[start])
for i in range(len(names)):
    fetch(s, names[i:i + SIZE])
for i in range(0, len(names), STEP):
    fetch(s, names[i:i + STEP])
def fetch(s, names):
    return list(s.scalars(stmt))
""")
    assert len(violations(path)) == 3


def test_duplicate_snapshot_and_thanks_reads(tmp_path):
    path = tmp_path / "home_payload.py"
    path.write_text("""def featured():
    return catalog_read.replica_rows('/api/lists/')
def members():
    return catalog_read.collection_payload('/api/lists/', {})
def v1_tool_signals():
    return repo.approved_thanks_count(s, name), repo.has_approved_thanks(s, name, uid)
""")
    assert len(violations(path)) == 2
    path.write_text("""def build():
    lists = catalog_read.replica_rows('/api/lists/')
    return featured(lists), members(lists)
def v1_tool_signals():
    return repo.signal_counts(s, name, uid, since), repo.latest_public_health_target(s, name)
""")
    assert violations(path) == []

# SPDX-License-Identifier: GPL-3.0-or-later
"""Regression checks for per-row SQL in the people projections."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from tools.check_people_queries import violations


def test_repeated_queries_and_local_wrappers(tmp_path: Path) -> None:
    path = tmp_path / "people_index.py"
    path.write_text("""def one(s, key):
    return s.get(Person, key)

def refresh_activity_summaries(session, ids):
    for key in ids:
        session.get(Person, key)
    while session.scalar(next_query):
        pass
    [one(session, key) for key in ids]
    {key: session.query(key) for key in ids}
    {key for key in ids if session.execute(eligible(key))}
    (item for key in ids for item in session.scalars(items(key)))
    for batch in query_batches(ids):
        for key in batch:
            session.get(Person, key)
""")
    assert len(violations(path)) == 7


def test_bulk_queries_and_ordered_binding_writes(tmp_path: Path) -> None:
    path = tmp_path / "source_attestations.py"
    path.write_text("""def _refresh_bindings(s, row):
    s.execute(write(row))

def refresh_source_ids(s, ids):
    rows = {r.id: r for r in s.scalars(select(Person).where(Person.id.in_(ids)))}
    for batch in people_index.query_batches(ids):
        s.execute(select(Item).where(Item.source_id.in_(batch)))
    for key in s.scalars(select(Source.id)):
        _refresh_bindings(s, rows.get(key))
""")
    assert not violations(path)


def test_claim_user_and_pending_conflict_lookups(tmp_path: Path) -> None:
    claims = tmp_path / "maintainer_index.py"
    claims.write_text("""def sync_author_claim_edges(s, claims):
    for name in names:
        for user in s.execute(users(name)).scalars():
            assign(user, claims)

def _assign_claim_users(s, names):
    for batch in people_index.query_batches(names):
        for row in s.execute(users(batch)):
            assign(row)
""")
    conflicts = tmp_path / "people_reconcile.py"
    conflicts.write_text("""def _record_account_binding_conflicts(session, rows):
    for row in rows:
        session.execute(conflicts(row)).scalar_one_or_none()
    for row, pending in session.execute(joined_bindings):
        record(row, pending)
""")
    assert violations(claims) == [f"{claims}:3 batch s.execute outside the per-item loop"]
    assert violations(conflicts) == [f"{conflicts}:3 batch session.execute outside the per-item loop"]

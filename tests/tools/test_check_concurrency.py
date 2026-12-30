# SPDX-License-Identifier: GPL-3.0-or-later
"""Regression samples for the mutation admission gate."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from tools.check_concurrency import violations


def test_mutation_guards(tmp_path):
    path = tmp_path / "v1_write.py"
    path.write_text("""@write_guard
def update():
    row=session.get(Model,key)
    row.counter+=1
    row.tags=merge(row.tags,tags)
    publish_issue(title,body)
""")
    assert len(violations(path)) == 4
    path.write_text("""@write_guard
@serialize_write
def update():
    row=session.get(Model,key,with_for_update=True)
    row.counter+=1
    reserve_issue(key)
    publish_issue(title,body)
""")
    assert not violations(path)


def test_shared_temporary_and_unguarded_route(tmp_path):
    path = tmp_path / "tool_assets.py"
    path.write_text("""def _store_file():
    temp=f".{digest}.tmp"
""")
    assert len(violations(path)) == 1
    route = tmp_path / "v1_overlay.py"
    route.write_text("@write_guard\ndef put(): mutate()\n")
    assert len(violations(route)) == 1

# SPDX-License-Identifier: GPL-3.0-or-later
"""Keep refresh jobs from turning a batch back into one query per item."""

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from tools.check_refresh_queries import violations


@pytest.mark.parametrize(
    ("module", "source"),
    [
        ("catalog_validation", "def _record():\n for name in names: s.get(Projection, name)"),
        ("digests", "def overdue_periods():\n while session.scalar(oldest): pass"),
        ("digests", "def _period_captures(): return [p for p in periods if session.execute(q)]"),
        ("wiki_tool_store", "def _write(): return {n: load_tools(s, Tool, [n]) for n in names}"),
        ("wiki_tool_store", "def _write(): return (r for n in names for r in session.scalars(q))"),
        ("wiki_tool_store", "def _write(): return {lookup(n) for n in names}\ndef lookup(n): return s.get(Tool, n)"),
    ],
)
def test_per_item_query(tmp_path: Path, module: str, source: str) -> None:
    path = tmp_path / (module + ".py")
    path.write_text(source)
    assert len(list(violations(path))) == 1


def test_one_query_then_memory_lookups(tmp_path: Path) -> None:
    path = tmp_path / "wiki_tool_store.py"
    path.write_text(
        "def _write():\n"
        " rows = {r.name: r for r in session.scalars(select(Tool).where(Tool.name.in_(names)))}\n"
        " for name in names: renderers[name](rows.get(name))\n"
    )
    assert not list(violations(path))


@pytest.mark.parametrize(
    ("stride", "slice_", "errors"),
    [
        ("BATCH_SIZE", "i:i + BATCH_SIZE", 0),
        ("1", "i:i + BATCH_SIZE", 1),
        ("BATCH_SIZE", "i:i + 1", 1),
    ],
)
def test_loads_whole_batches(tmp_path: Path, stride: str, slice_: str, errors: int) -> None:
    path = tmp_path / "catalog_validation.py"
    path.write_text(
        "def _projection_fields():\n"
        f" for i in range(0, len(names), {stride}): load_tools(s, Tool, names[{slice_}])\n"
    )
    assert len(list(violations(path))) == errors

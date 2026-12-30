# SPDX-License-Identifier: GPL-3.0-or-later
"""Query budgets and data semantics for the scheduled refresh jobs."""

from collections.abc import Iterator
from contextlib import contextmanager
from datetime import datetime, timedelta

import pytest
from sqlalchemy import MetaData, String, event, null, select

from backend import catalog_validation, db, digests, wiki_tool_store
from backend.models import Base, CanonicalToolCache, CatalogToolProjection, DigestEdition, ToolActivityEvent
from backend.requested_keys import BATCH_SIZE
from backend.sync import SOURCE_OFFICIAL

NOW = datetime(2026, 2, 2, 6)
URL = "https://example.org/shared"
SOURCE = wiki_tool_store.WikiSource("gadget", "gadget-x-", "retired", 60, 90)


@pytest.fixture(autouse=True)
def database() -> None:
    db.configure("sqlite://")
    metadata = MetaData()
    # Exercise callers with database equality that differs from Python's.
    for model in (CanonicalToolCache, CatalogToolProjection):
        table = Base.metadata.tables[model.__tablename__].to_metadata(metadata)
        table.c.tool_name.type = String(255, collation="NOCASE")
    # Exercise SQL MIN's missing timestamp fallback on a nullable test column.
    events = Base.metadata.tables[ToolActivityEvent.__tablename__].to_metadata(metadata)
    events.c.captured_at.nullable = True
    Base.metadata.tables[DigestEdition.__tablename__].to_metadata(metadata)
    metadata.create_all(db.engine())


@contextmanager
def _reads() -> Iterator[list[str]]:
    statements: list[str] = []

    def record(_connection: object, _cursor: object, sql: str, *_args: object) -> None:
        if sql.lstrip().upper().startswith("SELECT"):
            statements.append(sql)

    engine = db.engine()
    event.listen(engine, "before_cursor_execute", record)
    try:
        yield statements
    finally:
        event.remove(engine, "before_cursor_execute", record)


@pytest.mark.parametrize(("days", "weeks", "months"), [(1, 0, 0), (45, 6, 1)])
def test_overdue_reads_events_and_editions_once(days: int, weeks: int, months: int) -> None:
    start = datetime(2026, 1, 7)
    with db.session_scope() as session:
        for i in range(days):
            when = start + timedelta(days=i)
            session.add(ToolActivityEvent(upstream_id=str(i), tool_name=str(i), event_at=when, captured_at=when))

    now = start + timedelta(days=days, hours=6)
    with _reads() as statements:
        late = digests.overdue_periods(now=now, grace=timedelta(hours=6))

    assert len(statements) == 2
    assert late == digests.due_periods(now=now)
    assert [sum(p.cadence == cadence for p in late) for cadence in digests.CADENCES] == [days, weeks, months]


def test_month_at_horizon_includes_first_day_and_ignores_missing_or_unrelated_captures(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("DIGEST_BACKFILL_DAYS", "1")
    cutoff = datetime(2026, 2, 1)
    with db.session_scope() as session:
        for i, (day, offset) in enumerate([(1, 0), (31, 120), (31, 60), (31, None)]):
            session.add(
                ToolActivityEvent(
                    upstream_id=str(i),
                    tool_name=str(i),
                    event_at=datetime(2026, 1, day, i),
                    captured_at=null() if offset is None else cutoff + timedelta(seconds=offset),
                )
            )
        session.add(
            ToolActivityEvent(
                upstream_id="update",
                tool_name="ignored",
                event_type="updated",
                event_at=datetime(2026, 1, 31),
                captured_at=cutoff,
            )
        )

    late = digests.overdue_periods(now=NOW, grace=NOW - cutoff)
    assert [(p.cadence, p.key) for p in late] == [("monthly", "2026-01")]
    late = digests.overdue_periods(now=NOW, grace=NOW - cutoff - timedelta(seconds=60))
    assert [(p.cadence, p.key) for p in late] == [("daily", "2026-01-31"), ("monthly", "2026-01")]


def test_period_with_no_capture_uses_close_time() -> None:
    with db.session_scope() as session:
        session.add(
            ToolActivityEvent(upstream_id="1", tool_name="tool", event_at=datetime(2026, 2, 1), captured_at=null())
        )
    late = digests.overdue_periods(now=NOW, grace=timedelta(hours=6))
    assert [p.cadence for p in late] == ["daily", "weekly"]


@pytest.mark.parametrize(("size", "reads"), [(1, 2), (100, 2), (BATCH_SIZE + 1, 3)])
def test_wiki_queries_inventory_then_only_missing_names(size: int, reads: int) -> None:
    wanted: dict[str, wiki_tool_store.WikiRecord] = {f"gadget-x-{i}": {"url": URL} for i in range(size)}
    counts = dict.fromkeys(("written", "retired", "unchanged", "conflicted"), 0)
    with _reads() as statements, db.session_scope() as session:
        retired, written = wiki_tool_store._write(session, SOURCE, wanted, counts, NOW)
    assert len(statements) == reads
    assert written == list(wanted)
    assert not retired
    with _reads() as statements, db.session_scope() as session:
        assert wiki_tool_store._write(session, SOURCE, wanted, counts, NOW) == ([], [])
    assert len(statements) == 1
    assert counts["unchanged"] == size


def test_foreign_collision_and_wiki_retirement_respect_source_and_stored_spelling() -> None:
    with db.session_scope() as session:
        for name in ("gadget-x-FOREIGN", "gadget-x-SAME", "gadget-x-b", "gadget-x-a", "gadget-y-tool"):
            session.add(
                CanonicalToolCache(
                    tool_name=name,
                    source=SOURCE_OFFICIAL if name.endswith("FOREIGN") else SOURCE.source,
                    record={"url": URL},
                    expires_at=NOW,
                    stale_until=NOW,
                )
            )
    wanted: dict[str, wiki_tool_store.WikiRecord] = {
        "gadget-x-foreign": {"url": URL + "/changed"},
        "gadget-x-same": {"url": URL},
        "gadget-x-new": {"url": URL},
    }
    counts = dict.fromkeys(("written", "retired", "unchanged", "conflicted"), 0)
    with _reads() as statements, db.session_scope() as session:
        retired, written = wiki_tool_store._write(session, SOURCE, wanted, counts, NOW)

    assert len(statements) == 2
    assert retired == ["gadget-x-a", "gadget-x-b"]
    assert written == ["gadget-x-new"]
    assert counts == {"written": 1, "retired": 2, "unchanged": 1, "conflicted": 1}
    with db.session_scope() as session:
        rows = {r.tool_name: r for r in session.scalars(select(CanonicalToolCache))}
        assert set(rows) == {"gadget-x-FOREIGN", "gadget-x-SAME", "gadget-x-new", "gadget-y-tool"}
        assert rows["gadget-x-FOREIGN"].source == SOURCE_OFFICIAL
        assert rows["gadget-x-FOREIGN"].record == {"url": URL}


@pytest.mark.parametrize(("size", "reads"), [(1, 1), (20, 1), (BATCH_SIZE + 1, 2)])
def test_shared_target_loads_each_batch_once_and_rechecks_values(size: int, reads: int) -> None:
    fields = []
    with db.session_scope() as session:
        for i in range(size):
            name = f"tool-{i}"
            session.add(
                CatalogToolProjection(
                    tool_name=name.upper(),
                    effective_record={"url": URL, "repository": URL if i else URL + "/changed"},
                    validation={"url": {"existing": True}},
                )
            )
            fields.extend([(name, "url", URL), (name, "repository", URL)])

    with _reads() as statements:
        written = catalog_validation._record(fields, {"reachable": True})
    assert len(statements) == reads
    assert written == 2 * size - 1
    with db.session_scope() as session:
        for row in session.scalars(select(CatalogToolProjection)):
            assert row.validation["url"]["existing"]
            assert row.validation["url"]["checkedValue"] == URL
            if row.tool_name == "TOOL-0":
                assert "repository" not in row.validation
            else:
                assert row.validation["repository"]["reachable"]
                assert row.validation["repository"]["checkedAt"] == row.validation["url"]["checkedAt"]

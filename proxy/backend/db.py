# SPDX-License-Identifier: GPL-3.0-or-later
"""Database engine + session plumbing (SQLAlchemy).

SQLite (repo-local file) in development and tests; ToolsDB (MariaDB via
PyMySQL) on Toolforge through the TOOLHUB_DB_URL env var. `configure()` may be
called again with a new URL (tests do this per-fixture) — the previous engine
is disposed.
"""

import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from typing import TypeVar

from sqlalchemy import Connection, Engine, create_engine, inspect, text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from backend.failure_reporting import report_failure
from backend.models import Base
from backend.mutation_lease import check_ownership

T = TypeVar("T")

_engine: Engine | None = None
_session_factory: sessionmaker[Session] | None = None

#: What the tool account may hold open across every process at once. Not ours
#: to raise -- it is the ToolsDB grant, and the numbers below are shares of it.
TOOLSDB_ACCOUNT_CONNECTION_LIMIT = 20
#: uwsgi workers the Toolforge webservice runs, each of four threads. Declared
#: here because the fleet's share of the account is this many times the
#: per-worker ceiling, and that product is the number that has to stay small.
WEBSERVICE_WORKERS = 4
#: Job processes alive in an ordinary minute. Measured at five, planned at four
#: with one of them locking: five leaves the account 21 of 20 once a locking job
#: is counted honestly, and this is the assumption that gives way rather than
#: the arithmetic. It is the weakest number here and it is load-bearing -- a
#: sixth process, or a second locking one, is outside what this plans for.
#:
#: Checked against jobs.yaml by `job_catalog.concurrent_process_ceiling()`,
#: which counts continuous jobs always and scheduled jobs at the busiest
#: minute. The two agree, and a test asserts they still do -- so a job added
#: without room for it fails there rather than in production.
#:
#: They did not always agree. Two jobs were added on 2026-09-06 without this
#: number moving, and the measurement said SEVEN: about 24 connections against
#: a grant of 20, which is what `catalog-projection` returned
#: `max_user_connections` for. Getting back to four took three things, and only
#: the last of them was the one that mattered most:
#:
#:   - wiki-registry and catalog-integrity moved off :17, where they met
#:     crawler and job-watchdog. Rare jobs, but a grant is sized against the
#:     worst minute rather than the typical one.  (7 -> 6)
#:   - people-reconcile-incremental, which ran every minute and updated 0 of
#:     14,551 person_identifiers rows in a measured hour, went to every ten.
#:   - the harmonics were broken. */5, */10 and */15 all fire together on the
#:     hour, so statistics-refresh and catalog-sync were given offsets. This is
#:     what took it to four, and it cost no cadence at all.  (5 -> 4)
CONCURRENT_JOB_PROCESSES = 4
#: Connections deliberately left unspent. A pool recycling a connection can hold
#: the old and the new for an instant, and retry_on_disconnect disposes a pool
#: and reconnects mid-run, so a plan that exactly equals the grant has nowhere to
#: put either. Production was running at exactly 20 of 20 on 2026-09-02 and
#: returned a max_user_connections 500 the moment anything transient appeared:
#: fitting is not the same as fitting with room, and only the second is a budget.
ACCOUNT_HEADROOM = 2

# Per-process connection budget. One account allows 20 connections and two
# kinds of process spend them. Sizing both from the same pair of numbers said a
# job costs what a webservice worker costs, which is what exhausted the
# account.
#
# The webservice is a fleet, not a process: at 2 + 2 it claimed 16 of the 20 on
# its own and left four for every job together, so a routine minute -- a page
# fan-out during a scheduled run -- put the account over and returned HTTP 500.
# Four threads per worker means a worker can still want more than it may have;
# the extra requests now wait on pool_timeout for a connection that exists
# instead of racing for one the database will refuse. Waiting is usually the
# better failure, because most requests are static files or shared-cache hits
# that take no connection at all.
#
# It is not free. Measured on 2026-09-02, 28.8% of requests took over a second
# and the slowest took 28.9s (/v1/catalog/search/facets/?include_archived=1,
# then /v1/coverage/ at 11.4s), so one such request can hold a worker's
# connection for longer than POOL_TIMEOUT_SECONDS and make its neighbors fail
# waiting. That trade is deliberate -- a queue timeout is bounded, local to one
# worker and attributable, where exhausting the account failed requests at
# random across the whole fleet -- but it is only sound while the slow tail
# stays small. Those endpoints need a cache or a cheaper query; until then this
# ceiling is doing more work than it should have to.
POOL_SIZE_PER_WORKER = 1
POOL_OVERFLOW_PER_WORKER = 1
# A job process is not a webservice worker and must not be budgeted like one.
# One unit of work needs two connections rather than one: advisory_lock() holds
# a connection of its own for as long as its body runs, and the body then opens
# a session -- so a job given a single connection would wait out pool_timeout
# and fail instead of taking its lock. Two is therefore the floor, not a
# choice.
CONNECTIONS_PER_CONCURRENT_UNIT = 2
#: ...and four when it takes a lock, which is measured rather than reasoned.
#: Two was derived from advisory_lock plus a session, and three from run_job's
#: intent lock on top; both were arrived at by reading the scaffold, and both
#: were wrong, because people_reconcile.run() takes a *third* advisory lock
#: (source_attestations.SOURCE_WRITER_LOCK) fourteen frames below the entrypoint
#: where no reading of run_job would find it.
#:
#: Instrumenting the pool settled it. Peak concurrent checkouts, measured on
#: production on 2026-09-03 with the ceiling lifted so nothing could fail on the
#: number being measured:
#:
#:     people-identity-reconcile  4      catalog-sync         2
#:     source-attestations        3      statistics-refresh   2
#:     projection-refresh         3      catalog-projection   2
#:
#: Four is the worst observed, not a proven maximum: a contended run, a fired
#: retry, or a branch none of those runs took could hold more. It also spends
#: the last of the account -- 8 + 4 + 6 = 18, and 18 + ACCOUNT_HEADROOM is
#: exactly the 20 granted. A fifth would not fit, so the next job that nests
#: another lock is a conversation about the grant, not about this constant.
CONNECTIONS_PER_LOCKING_UNIT = 4
# ...and only one of them is kept between operations. Jobs are network-bound
# (measured duty cycles are 0.1-12%), so a retained second connection sits idle
# nearly all the time while still counting against the account; overflow
# connections are closed on return, which is what a burst wants.
POOL_SIZE_PER_JOB = 1
# ToolsDB drops idle connections; recycle below that so a pooled connection is
# never handed out already dead.
POOL_RECYCLE_SECONDS = 280
# Wait briefly for a free connection, then fail loudly rather than pile up.
POOL_TIMEOUT_SECONDS = 10


def _schema_additions() -> dict[str, dict[str, str]]:
    """Columns added after the first Toolforge deployment.

    `Base.metadata.create_all()` creates missing tables but intentionally does
    not mutate existing tables. These additive DDL snippets are the small,
    explicit migration layer the runbook calls for until schema churn justifies
    Alembic.
    """
    text_col = "LONGTEXT" if engine().dialect.name in {"mysql", "mariadb"} else "TEXT"
    json_col = "JSON"
    true_default = "TRUE" if engine().dialect.name in {"mysql", "mariadb"} else "1"
    return {
        "api_cache": {
            "path": "VARCHAR(512) NOT NULL DEFAULT ''",
            "collection": "VARCHAR(64) NOT NULL DEFAULT ''",
            "detail_key": "VARCHAR(255) NOT NULL DEFAULT ''",
        },
        "users": {
            "role": "VARCHAR(32) NOT NULL DEFAULT 'user'",
            "session_epoch": "INTEGER NOT NULL DEFAULT 0",
            "person_id": "INTEGER NULL",
            "wikimedia_global_user_id": "VARCHAR(64) NULL",
        },
        "toolhub_tokens": {
            "last_validated_at": "DATETIME NULL",
            "last_failure_at": "DATETIME NULL",
        },
        "favorites": {
            "created_by_user_id": "INTEGER NULL",
            "source": "VARCHAR(32) NOT NULL DEFAULT 'local'",
            "sync_status": "VARCHAR(32) NOT NULL DEFAULT 'local_draft'",
            "last_synced_at": "DATETIME NULL",
            "last_error": f"{text_col} NULL",
        },
        "lists": {
            "created_by_user_id": "INTEGER NULL",
            "official_list_id": "INTEGER NULL",
            "source": "VARCHAR(32) NOT NULL DEFAULT 'local'",
            "sync_status": "VARCHAR(32) NOT NULL DEFAULT 'local_draft'",
            "last_synced_at": "DATETIME NULL",
            "last_error": f"{text_col} NULL",
            "last_toolhub_response": f"{json_col} NULL",
            "validation_errors": f"{json_col} NULL",
            "deleted_at": "DATETIME NULL",
        },
        "tools": {
            "created_by_user_id": "INTEGER NULL",
            "official_name": "VARCHAR(255) NULL",
            "visibility": "VARCHAR(32) NOT NULL DEFAULT 'private'",
            "source": "VARCHAR(32) NOT NULL DEFAULT 'local'",
            "sync_status": "VARCHAR(32) NOT NULL DEFAULT 'local_draft'",
            "review_status": "VARCHAR(32) NOT NULL DEFAULT 'approved'",
            "last_synced_at": "DATETIME NULL",
            "last_error": f"{text_col} NULL",
            "last_toolhub_response": f"{json_col} NULL",
            "validation_errors": f"{json_col} NULL",
            "deleted_at": "DATETIME NULL",
        },
        "tool_overlays": {
            "created_by_user_id": "INTEGER NULL",
            "base_revision": "VARCHAR(255) NULL",
            "field_statuses": f"{json_col} NULL",
            "source": "VARCHAR(32) NOT NULL DEFAULT 'local'",
            "sync_status": "VARCHAR(32) NOT NULL DEFAULT 'local_draft'",
            "last_synced_at": "DATETIME NULL",
            "last_error": f"{text_col} NULL",
            "last_toolhub_response": f"{json_col} NULL",
            "validation_errors": f"{json_col} NULL",
            "review_status": "VARCHAR(32) NOT NULL DEFAULT 'open'",
            "deleted_at": "DATETIME NULL",
        },
        "activity": {
            "created_by_user_id": "INTEGER NULL",
            "object_type": "VARCHAR(32) NULL",
            "object_key": "VARCHAR(255) NULL",
            "action": "VARCHAR(64) NULL",
            "official_status": "VARCHAR(32) NULL",
            "payload": f"{json_col} NULL",
            "source": "VARCHAR(32) NOT NULL DEFAULT 'local'",
            "sync_status": "VARCHAR(32) NOT NULL DEFAULT 'evolved_real'",
            "last_synced_at": "DATETIME NULL",
            "last_error": f"{text_col} NULL",
        },
        "crawler_urls": {
            "created_by_user_id": "INTEGER NULL",
            "official_crawler_url_id": "INTEGER NULL",
            "source": "VARCHAR(32) NOT NULL DEFAULT 'local'",
            "enabled": f"BOOLEAN NOT NULL DEFAULT {true_default}",
            "last_checked_at": "DATETIME NULL",
            "last_status": "VARCHAR(64) NULL",
            "last_error": f"{text_col} NULL",
            "last_toolhub_response": f"{json_col} NULL",
            "validation_errors": f"{json_col} NULL",
            "sync_status": "VARCHAR(32) NOT NULL DEFAULT 'local_draft'",
            "last_synced_at": "DATETIME NULL",
        },
        "crawler_runs": {
            "source": "VARCHAR(32) NOT NULL DEFAULT 'local'",
            "sync_status": "VARCHAR(32) NOT NULL DEFAULT 'evolved_real'",
            "skipped": f"{json_col} NULL",
        },
        "tool_events": {
            "created_by_user_id": "INTEGER NULL",
            "source": "VARCHAR(32) NOT NULL DEFAULT 'local'",
            "sync_status": "VARCHAR(32) NOT NULL DEFAULT 'evolved_real'",
            "last_synced_at": "DATETIME NULL",
            "last_error": f"{text_col} NULL",
        },
        "tool_thanks": {
            "created_by_user_id": "INTEGER NULL",
            "review_status": "VARCHAR(32) NOT NULL DEFAULT 'approved'",
            "source": "VARCHAR(32) NOT NULL DEFAULT 'local'",
            "sync_status": "VARCHAR(32) NOT NULL DEFAULT 'evolved_real'",
            "last_synced_at": "DATETIME NULL",
            "last_error": f"{text_col} NULL",
        },
        "source_analysis_reports": {
            "created_by_user_id": "INTEGER NULL",
            "review_notes": f"{text_col} NULL",
            "reviewed_at": "DATETIME NULL",
            "source": "VARCHAR(32) NOT NULL DEFAULT 'local'",
            "sync_status": "VARCHAR(32) NOT NULL DEFAULT 'evolved_real'",
        },
        "tool_catalog_sync_state": {
            "reconcile_next_page": "INTEGER NOT NULL DEFAULT 1",
            "reconcile_cycles_completed": "INTEGER NOT NULL DEFAULT 0",
            "reconcile_last_at": "DATETIME NULL",
            "snapshot_generation": "INTEGER NOT NULL DEFAULT 0",
            "snapshot_next_page": "INTEGER NOT NULL DEFAULT 1",
            "snapshot_expected_count": "INTEGER NOT NULL DEFAULT 0",
            "snapshot_started_at": "DATETIME NULL",
            "recent_latest_marker": "VARCHAR(255) NULL",
            "recent_pending_tools": f"{json_col} NULL",
            "recent_scan_page": "INTEGER NOT NULL DEFAULT 1",
            "recent_scan_latest_marker": "VARCHAR(255) NULL",
            "recent_scan_boundary_marker": "VARCHAR(255) NULL",
            "recent_cursor_recovery_required": "BOOLEAN NOT NULL DEFAULT 0",
            "recent_last_at": "DATETIME NULL",
            "detail_hydration_cursor": "VARCHAR(255) NULL",
            "detail_hydration_pending_tools": f"{json_col} NULL",
            "status": "VARCHAR(32) NOT NULL DEFAULT 'idle'",
            "last_started_at": "DATETIME NULL",
            "last_success_at": "DATETIME NULL",
            "last_completed_at": "DATETIME NULL",
            "last_error": f"{text_col} NULL",
            "source": "VARCHAR(32) NOT NULL DEFAULT 'official'",
            "sync_status": "VARCHAR(32) NOT NULL DEFAULT 'official'",
        },
        "canonical_tool_cache": {
            "search_text": f"{text_col} NULL",
            # NULL until `backfill_search_text` reaches the row; relevance
            # reads NULL as "no title match", never as an error.
            "search_title": f"{text_col} NULL",
            "search_keywords": f"{text_col} NULL",
            "card_record": f"{json_col} NULL",
            "modified_at_sort": "DATETIME NULL",
            "generation": "INTEGER NOT NULL DEFAULT 0",
            # Empty is the correct value for every row that existed before this
            # column did: nothing had measured whether anybody used them, and
            # saying so is what the empty value means.
            "lifecycle": "VARCHAR(16) NOT NULL DEFAULT ''",
            # NULL, not 0: an un-backfilled row must be distinguishable from a
            # tool that is genuinely not deprecated, or the Status counts go
            # quietly wrong instead of visibly unfinished.
            "deprecated": "BOOLEAN NULL",
            "experimental": "BOOLEAN NULL",
        },
        "toolforge_account_projection": {
            "developer_username": "VARCHAR(255) NOT NULL DEFAULT ''",
            "normalized_developer_username": "VARCHAR(255) NOT NULL DEFAULT ''",
            "ldap_created_at": "VARCHAR(32) NOT NULL DEFAULT ''",
        },
        "people": {
            # Filled by the one-off data migration. UUID generation is kept out
            # of worker-start DDL because it is proportional to row count.
            "public_id": "VARCHAR(36) NULL",
            "public_slug": "VARCHAR(96) NULL",
        },
        "person_tool_relationships": {
            "verified_at": "DATETIME NULL",
        },
        "person_identifiers": {
            "identifier_kind": "VARCHAR(32) NOT NULL DEFAULT 'handle'",
            "source": "VARCHAR(64) NOT NULL DEFAULT 'local'",
            "is_current": f"BOOLEAN NOT NULL DEFAULT {true_default}",
            "verified_at": "DATETIME NULL",
            "last_seen_at": "DATETIME NULL",
            "retired_at": "DATETIME NULL",
            "updated_at": "DATETIME NULL",
        },
        "tool_author_claims": {
            "user_id": "INTEGER NULL",
            "requested_relationship": "VARCHAR(32) NOT NULL DEFAULT ''",
            "revoked_at": "DATETIME NULL",
            "created_at": "DATETIME NULL",
            "updated_at": "DATETIME NULL",
        },
        "tool_author_keys": {
            "user_id": "INTEGER NULL",
        },
        "tool_relationship_evidence": {
            "observed_name": "VARCHAR(255) NOT NULL DEFAULT ''",
        },
        "toolinfo_discovery": {
            "payload": f"{json_col} NULL",
        },
        "user_script_census_state": {
            "sweep_cursor": "INTEGER NOT NULL DEFAULT 0",
            # No backfill: an existing row cannot say which road it took, and
            # guessing would either strand the wikis swept from the index or
            # re-sweep the ones that were not. Blank means unknown, which the
            # sweep resolves by enumerating once and writing down what it got.
            "enumeration_source": "VARCHAR(32) NOT NULL DEFAULT ''",
        },
        "user_script_imports": {
            # Null means "no page we hold answers to that name", which is the
            # normal state for a load pointing outside the census. The resolver
            # fills it in as the pages arrive; nothing reads it as a count.
            "target_page_id": "INTEGER NULL",
            # A ResourceLoader module name, set only for the loads that name one
            # instead of a page. Blank on every row written before this existed,
            # which is the same value those rows would get if rewritten: they
            # were stored as titles, and the next sweep of each page corrects
            # them. Widening the table's unique key to include it is a migration
            # (`_widen_userscript_import_key`), not additive DDL.
            "target_module": "VARCHAR(255) NOT NULL DEFAULT ''",
        },
        # Both directory tables are deleted and rebuilt whole on every
        # projection run, so these need no backfill -- the next run writes them.
        # They still need the column to exist before that run does.
        "user_script_directory": {
            "script_id": "INTEGER NULL",
            # Rewritten whole by the next projection run, like every other
            # column here; it only has to exist before that run does.
            "created_at_wiki": "VARCHAR(32) NOT NULL DEFAULT ''",
            # Likewise rewritten whole by the next projection run.
            "touched_at_wiki": "VARCHAR(32) NOT NULL DEFAULT ''",
            # Likewise. Blank until the projection that follows the first
            # creation-date pass carrying authors, which is one run behind it.
            "first_author_wiki": "VARCHAR(255) NOT NULL DEFAULT ''",
        },
        "user_script_directory_members": {
            "script_id": "INTEGER NULL",
            "origin_id": "INTEGER NULL",
        },
        "user_script_pages": {
            # Empty until a sweep reaches the Wiki Replicas. The directory's
            # tie-break reads it as a string and falls back when it is blank, so
            # a deployment that never gets a replica connection stays correct.
            "created_at_wiki": "VARCHAR(32) NOT NULL DEFAULT ''",
            # Empty until the page is next read. An empty sketch resembles
            # nothing, so the near-copy fold simply does not fire on a row that
            # predates it -- see `proxy/migrate.py`, which fills them in from
            # the bodies already stored rather than waiting for another sweep.
            "sketch": "VARCHAR(1024) NOT NULL DEFAULT ''",
            # Empty until `backend.userscript_docs` asks the wiki whether the
            # page beside this one exists. Empty and never-asked look the same
            # in this column on purpose -- `docs_checked_at` carries that
            # difference, and NULL there is what makes an existing deployment's
            # every row pending rather than settled as undocumented.
            "docs_title": "VARCHAR(512) NOT NULL DEFAULT ''",
            "docs_checked_at": "DATETIME NULL",
            # Empty until the creation-date lane reaches the replicas again.
            # Rows dated before authors were read keep their date and acquire a
            # name on the next pass, which is why that lane asks for pages
            # missing either field rather than only for undated ones.
            "first_author_wiki": "VARCHAR(255) NOT NULL DEFAULT ''",
        },
        "wiki_gadgets": {
            # A gadget's own code, and the two columns that keep re-reading it
            # cheap. Empty until the gadget-source job has walked the wiki: a
            # deployment that never fetches simply infers from the description
            # message as it did before, which is what every existing row has.
            "body": "MEDIUMTEXT NULL",
            "body_fingerprint": "VARCHAR(64) NOT NULL DEFAULT ''",
            "body_fetched_at": "DATETIME NULL",
            # Empty until a census reaches the Wiki Replicas, exactly as for
            # `user_script_pages` above: a deployment that never gets a replica
            # connection publishes no gadget creation dates and nothing else
            # changes.
            "created_at_wiki": "VARCHAR(32) NOT NULL DEFAULT ''",
            # Empty until a census reaches the Wiki Replicas, on the same terms:
            # a gadget with no last-edit date publishes no `modified_date` and
            # simply sorts as unknown, rather than being dated from the day this
            # catalogue happened to read the wiki.
            "touched_at_wiki": "VARCHAR(32) NOT NULL DEFAULT ''",
            # Empty until a census reaches the replicas again. A gadget record
            # published before this column existed carried no author at all, so
            # filling it in only ever adds attribution and never revises one.
            "first_author_wiki": "VARCHAR(255) NOT NULL DEFAULT ''",
            # The gadget's own description message, reduced to plain text.
            # Nullable rather than NOT NULL DEFAULT '': adding it to a populated
            # table must not claim every existing row was read and found to say
            # nothing. The first census pass after this fills it.
            "description": f"{text_col} NULL",
        },
        "tool_inference": {
            # What the model actually replied, kept where the reply was refused.
            # Nullable on the same terms as `wiki_gadgets.description`: 4,260
            # rows were stored before this column existed and none of them kept
            # the reply, so NULL means "nobody wrote it down" and an empty
            # string means "asked, and nothing was refused". The sweep uses that
            # difference to find the rows worth asking about once more.
            "reply": f"{text_col} NULL",
            # Which lane produced the row, because the two cannot be re-checked
            # the same way: a user-script row is compared against
            # `user_script_pages.fingerprint`, a gadget row against a hash of
            # the description the wiki shows now. Defaulted rather than
            # nullable -- every row stored before this column came from the
            # user-script lane, which is what the default already says.
            "lane": "VARCHAR(16) NOT NULL DEFAULT 'user_script'",
            # 0 for every row stored before the prompt was versioned, which is
            # what puts them back in the window once it asks for a new field.
            "prompt_version": "INTEGER NOT NULL DEFAULT 0",
            # Empty means "no question recorded", which puts a row back in the
            # window for every field its lane can produce. proxy/migrate.py
            # fills it from prompt_version so the rows already answered are not
            # asked the same questions twice.
            "asked_signature": "VARCHAR(255) NOT NULL DEFAULT ''",
        },
        "catalog_curations": {
            "edit_kind": "VARCHAR(32) NOT NULL DEFAULT 'community'",
            "owner_proof": f"{json_col} NULL",
            "base_values": f"{json_col} NULL",
            "base_source_values": f"{json_col} NULL",
        },
        "catalog_tool_projection": {
            # Empty means "a standalone tool", which is what every row stored
            # before this column was implicitly claiming, so the default states
            # the old behaviour rather than a new one.
            "shape": "VARCHAR(32) NOT NULL DEFAULT ''",
        },
        "job_runs": {
            # The summary the job printed for this run. Nullable because the row
            # is written by the guard, which only learns the summary if the
            # child lived long enough to hand it over -- and because every run
            # recorded before that handoff existed has none.
            "summary": f"{json_col} NULL",
        },
        "repository_analysis_state": {
            "attempts": "INTEGER NOT NULL DEFAULT 0",
            # Nullable with no default, deliberately: every existing row starts
            # as "not yet looked for", and a DEFAULT would silently declare
            # several thousand not-yet-read tools assistant-free.
            "llm_assisted": "BOOLEAN NULL",
            "llm_provider": "VARCHAR(32) NOT NULL DEFAULT ''",
            "llm_model": "VARCHAR(128) NOT NULL DEFAULT ''",
            "llm_checked_at": "DATETIME NULL",
        },
        "person_reconciliation_queue": {
            "attempts": "INTEGER NOT NULL DEFAULT 0",
        },
        "person_reconciliation_mappings": {
            "evidence": f"{json_col} NULL",
            "reviewed_by_user_id": "INTEGER NULL",
            "reviewed_at": "DATETIME NULL",
            "review_notes": f"{text_col} NULL",
            "updated_at": "DATETIME NULL",
        },
        "person_reconciliation_conflicts": {
            "status": "VARCHAR(32) NOT NULL DEFAULT 'pending'",
            "reviewed_by_user_id": "INTEGER NULL",
            "reviewed_at": "DATETIME NULL",
            "review_notes": f"{text_col} NULL",
            "last_seen_at": "DATETIME NULL",
        },
        "tool_health_targets": {
            "source": "VARCHAR(32) NOT NULL DEFAULT 'local'",
            "sync_status": "VARCHAR(32) NOT NULL DEFAULT 'evolved_real'",
            "review_status": "VARCHAR(32) NOT NULL DEFAULT 'pending'",
            "last_synced_at": "DATETIME NULL",
            "deleted_at": "DATETIME NULL",
        },
        "tool_health_checks": {
            "source": "VARCHAR(32) NOT NULL DEFAULT 'local'",
            "sync_status": "VARCHAR(32) NOT NULL DEFAULT 'evolved_real'",
        },
        "tool_media": {
            "created_by_user_id": "INTEGER NULL",
            "review_status": "VARCHAR(32) NOT NULL DEFAULT 'pending'",
            "sync_status": "VARCHAR(32) NOT NULL DEFAULT 'evolved_real'",
            "last_synced_at": "DATETIME NULL",
            "last_error": f"{text_col} NULL",
            "deleted_at": "DATETIME NULL",
        },
    }


def _upgrade_schema() -> None:
    """Apply idempotent additive DDL for existing deployments.

    DDL only, deliberately. This runs from init_schema() on every worker
    start, so anything proportional to table size runs once per process on
    every restart — with several workers starting at once, against a table a
    live request needs. Row-level migrations belong in proxy/migrate.py, which
    the deploy runs once before the restart.
    """
    eng = engine()
    inspector = inspect(eng)
    existing_tables = set(inspector.get_table_names())
    with eng.begin() as conn:
        for table, columns in _schema_additions().items():
            if table not in existing_tables:
                continue
            existing_columns = {col["name"] for col in inspect(conn).get_columns(table)}
            for name, ddl in columns.items():
                if name not in existing_columns:
                    conn.exec_driver_sql(f"ALTER TABLE {table} ADD COLUMN {name} {ddl}")
        for table in ("repository_analysis_state", "person_reconciliation_queue"):
            if table in existing_tables:
                conn.exec_driver_sql(
                    f"UPDATE {table} SET attempts = 0 WHERE attempts IS NULL"  # noqa: S608 - fixed allowlist
                )


def pool_limits(*, web: bool, concurrency: int = 1, takes_lock: bool = False) -> tuple[int, int]:
    """Return ``(pool_size, max_overflow)`` for one process.

    Bounded on purpose. SQLAlchemy's defaults (5 pooled + 10 overflow) are per
    process, so four webservice workers alone would reach 60 against an account
    that allows 20, and the pool would hand out connections the database then
    refuses.

    ``concurrency`` is how many units of work the caller runs at once, not how
    many connections it wants: the two-per-unit conversion belongs here, next to
    the reason for it, so a caller that grows a thread pool says so in the units
    it already thinks in and cannot silently under-ask.
    """
    if web:
        return POOL_SIZE_PER_WORKER, POOL_OVERFLOW_PER_WORKER
    per_unit = CONNECTIONS_PER_LOCKING_UNIT if takes_lock else CONNECTIONS_PER_CONCURRENT_UNIT
    ceiling = per_unit * max(1, concurrency)
    return POOL_SIZE_PER_JOB, ceiling - POOL_SIZE_PER_JOB


def account_demand(*, widest_job_concurrency: int) -> int:
    """Return the connections the account must supply with everything busy at once.

    The webservice fleet, plus the widest job that declares concurrency, plus
    the rest of an ordinary minute's jobs at a single unit each.

    Counting every job at a single unit is what made this arithmetic wrong the
    first time: projection_refresh declares two units and so costs four
    connections where the others cost two, and the sum that ignored it read 18
    of 20 when the truth was exactly 20. Production returned a
    max_user_connections 500 from that overlap on 2026-09-02 while a budget test
    asserting the wrong sum passed. The widest declared job is the one the
    account has to survive, so it is the one this counts.
    """
    fleet = WEBSERVICE_WORKERS * sum(pool_limits(web=True))
    widest = sum(pool_limits(web=False, concurrency=widest_job_concurrency, takes_lock=True))
    others = (CONCURRENT_JOB_PROCESSES - 1) * sum(pool_limits(web=False))
    return fleet + widest + others


def configure(url: str, *, web: bool = False, concurrency: int = 1, takes_lock: bool = False) -> None:
    """Create (or replace) the process-wide engine and session factory.

    Defaults to the job budget rather than the webservice one, so a call site
    added later and left undeclared costs the account two connections instead
    of four.
    """
    global _engine, _session_factory  # noqa: PLW0603 — module-level singleton by design
    if _engine is not None:
        _engine.dispose()
    if url in {"sqlite://", "sqlite:///:memory:"}:
        # In-memory SQLite: share the one database across connections/threads.
        _engine = create_engine(
            url, poolclass=StaticPool, hide_parameters=True, connect_args={"check_same_thread": False}
        )
    else:
        pool_size, max_overflow = pool_limits(web=web, concurrency=concurrency, takes_lock=takes_lock)
        _engine = create_engine(
            url,
            hide_parameters=True,
            pool_pre_ping=True,
            pool_size=pool_size,
            max_overflow=max_overflow,
            pool_recycle=POOL_RECYCLE_SECONDS,
            pool_timeout=POOL_TIMEOUT_SECONDS,
        )
    _session_factory = sessionmaker(bind=_engine, expire_on_commit=False)


def engine() -> Engine:
    """Return the configured engine (configure() must have run)."""
    if _engine is None:
        msg = "backend.db.configure() has not been called"
        raise RuntimeError(msg)
    return _engine


# MariaDB's errno for a CREATE TABLE whose name is already taken.
# ``create_all`` asks whether each table exists and creates the ones that do
# not, but the question and the CREATE are two statements: two jobs starting in
# the same second both see a table missing and both try to make it. The loser
# gets this, and since ``create_all`` issues one statement per table, it gives
# up with the rest of the schema still uncreated.
TABLE_EXISTS_ERRNO = 1050
# One retry settles any number of tables lost to that race, because the retry
# skips everything that now exists. A second is only reachable if a third job is
# still creating tables, and stopping there keeps a genuinely broken CREATE from
# looping.
SCHEMA_CREATE_ATTEMPTS = 2


def _is_table_exists_error(error: BaseException) -> bool:
    """Say whether the database refused a CREATE because the table is there."""
    original = getattr(error, "orig", None)
    args: tuple[object, ...] = getattr(original, "args", ()) if original is not None else ()
    return bool(args) and args[0] == TABLE_EXISTS_ERRNO


def _create_missing_tables() -> None:
    """Create absent tables, treating a concurrent creator as the success it is.

    people-reconcile-incremental lost two runs on 2026-08-21 this way. Nothing
    was wrong when it happened: the table existed, which is the entire outcome
    this function wants, and only the job that asked second was told no. Looking
    again is the right answer, where failing the run discards a whole reconcile
    pass over a race that had already resolved itself.
    """
    for _attempt in range(SCHEMA_CREATE_ATTEMPTS - 1):
        try:
            Base.metadata.create_all(engine())
        except SQLAlchemyError as error:
            if not _is_table_exists_error(error):
                raise
        else:
            return
        # A concurrent creator won this table; looking again skips it and
        # creates whatever is still missing.
    # The last attempt is written outside the loop because it has no retry
    # behind it: whatever it raises is the answer.
    Base.metadata.create_all(engine())


def init_schema() -> None:
    """Create any missing tables (idempotent; see docs/RUNBOOK.md for changes)."""
    _create_missing_tables()
    _upgrade_schema()


@contextmanager
def advisory_lock(name: str, *, timeout_seconds: int = 0) -> Iterator[bool]:
    """Hold a best-effort process lock on MariaDB; remain a no-op on SQLite."""
    if engine().dialect.name not in {"mysql", "mariadb"}:
        yield True
        return
    connection = engine().connect()
    try:
        acquired = (
            connection.scalar(
                text("SELECT GET_LOCK(:name, :timeout)"),
                {"name": name, "timeout": max(0, int(timeout_seconds))},
            )
            == 1
        )
        try:
            yield acquired
        finally:
            if acquired:
                _release_advisory_lock(connection, name)
    finally:
        connection.close()


def _release_advisory_lock(connection: Connection, name: str) -> None:
    try:
        connection.scalar(text("SELECT RELEASE_LOCK(:name)"), {"name": name})
    except SQLAlchemyError:
        # MariaDB releases connection-scoped locks when an idle connection
        # resets. A failed explicit release must not fail a successful job.
        connection.invalidate()
    except BaseException:
        # Never return a potentially locked connection to the pool.
        connection.invalidate()
        raise


def advisory_lock_holder(name: str) -> int | None:
    """Return the connection id holding ``name``, or None if nobody does.

    Best effort in every direction, because this only ever runs on the failure
    path of a job that is about to skip: a lock whose holder cannot be named is
    still held, and the caller's report is worth strictly more with a missing
    field than it is not written at all. IS_USED_LOCK needs its own connection,
    which is why the answer can be stale the instant it is read -- it says who
    held the lock during the skip, not who holds it now, and that is the
    question worth answering.
    """
    if engine().dialect.name not in {"mysql", "mariadb"}:
        return None
    try:
        with engine().connect() as connection:
            holder = connection.scalar(text("SELECT IS_USED_LOCK(:name)"), {"name": name})
    except SQLAlchemyError:
        report_failure("db.advisory_lock_holder")
        return None
    return int(holder) if holder is not None else None


# MariaDB rolls one transaction back to break a lock cycle (1213) or gives up
# waiting for a lock (1205). Both mean "your work was undone, try again", not
# "your work was wrong", and both are routine when several bounded jobs touch
# the shared identity tables in the same minute. Retrying is the documented
# remedy; without it a scheduled sweep loses a whole run to a collision that
# resolves itself in milliseconds.
TRANSIENT_LOCK_ERRNOS = (1205, 1213)
DEFAULT_LOCK_RETRIES = 3
LOCK_RETRY_BACKOFF_SECONDS = 0.2


def lock_contention_report(limit: int = 4) -> str:
    """Describe the transactions open right now, for a job that just lost a row lock.

    A 1205 says only that something else held the row longer than the waiter
    would wait; it never says what. That left the person-table aborts
    undiagnosable from the logs -- three writers take three different advisory
    locks, so the blocker could have been any of them, and a fix chosen without
    knowing which is a guess. This names them.

    Best effort in every direction, like `advisory_lock_holder`: it runs only
    on a path that has already failed, `innodb_trx` needs the PROCESS privilege
    that a Toolforge tool account may not hold, and a report missing a field is
    worth more than an exception raised while reporting a failure.
    """
    if engine().dialect.name not in {"mysql", "mariadb"}:
        return ""
    try:
        with engine().connect() as connection:
            rows = connection.execute(
                text(
                    "SELECT trx_mysql_thread_id, trx_state, trx_started, trx_rows_locked, "
                    "LEFT(COALESCE(trx_query, ''), 120) AS q "
                    "FROM information_schema.innodb_trx ORDER BY trx_started LIMIT :limit"
                ),
                {"limit": int(limit)},
            ).all()
    except SQLAlchemyError as error:  # pragma: no cover - privilege-dependent
        return f"(innodb_trx unreadable: {type(error).__name__})"
    if not rows:
        return "(no open transactions by the time this was read)"
    return " | ".join(f"thread={row[0]} {row[1]} since {row[2]} rows_locked={row[3]} q={row[4]!r}" for row in rows)


def is_transient_lock_error(error: BaseException) -> bool:
    """Return True when the database undid the work and inviting a retry."""
    original = getattr(error, "orig", None)
    args: tuple[object, ...] = getattr(original, "args", ()) if original is not None else ()
    return bool(args) and args[0] in TRANSIENT_LOCK_ERRNOS


def run_with_lock_retry(
    work: Callable[[], T],
    *,
    attempts: int = DEFAULT_LOCK_RETRIES,
    sleep: Callable[[float], None] = time.sleep,
) -> T:
    """Run one unit of work again when the database rolled it back for a lock.

    ``work`` must own its transaction and be safe to repeat, which is why this
    wraps a whole session_scope() rather than living inside one: by the time
    the error surfaces the transaction is already gone.
    """
    attempt = 0
    while True:
        attempt += 1
        try:
            return work()
        except SQLAlchemyError as error:
            if not is_transient_lock_error(error) or attempt >= attempts:
                raise
            sleep(LOCK_RETRY_BACKOFF_SECONDS * attempt)


@contextmanager
def session_scope() -> Iterator[Session]:
    """Yield a session that commits on success and rolls back on error."""
    if _session_factory is None:
        msg = "backend.db.configure() has not been called"
        raise RuntimeError(msg)
    session = _session_factory()
    try:
        yield session
        check_ownership(session)
        session.commit()
    except Exception:
        session.rollback()
        raise
    finally:
        session.close()

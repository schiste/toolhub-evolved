# SPDX-License-Identifier: GPL-3.0-or-later
"""Tests for the authoritative Toolforge account and membership projection."""

import sys
from datetime import timedelta
from pathlib import Path

import pytest
from sqlalchemy import event
from sqlalchemy.dialects import mysql
from sqlalchemy.dialects.mysql import mariadb

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "proxy"))

import toolforge_account_sync  # noqa: E402
from backend import db  # noqa: E402
from backend.models import (  # noqa: E402
    ToolforgeAccountProjection,
    ToolforgeAccountSyncState,
    ToolforgeMembershipProjection,
    utcnow,
)


@pytest.fixture(autouse=True)
def database():
    db.configure("sqlite://")
    db.init_schema()


def account(
    uid: str,
    uid_number: str,
    *,
    developer_username: str = "",
    global_id: str = "",
    tools: tuple[str, ...] = (),
    ssh_keys: tuple[str, ...] = (),
) -> dict:
    return {
        "uid": [uid],
        "uidNumber": [uid_number],
        "cn": [developer_username or uid.title()],
        "createTimestamp": ["20130729163514Z"],
        "wikimediaGlobalAccountId": [global_id] if global_id else [],
        "wikimediaGlobalAccountName": [uid.title()] if global_id else [],
        "sshPublicKey": list(ssh_keys),
        "memberOf": [f"cn=tools.{tool},ou=servicegroups,dc=wikimedia,dc=org" for tool in tools],
        "pwdPolicySubentry": [],
    }


def test_sync_projects_bound_and_unbound_accounts_and_memberships():
    result = toolforge_account_sync.run(
        loader=lambda: [
            account("magnus", "3067", global_id="160", tools=("mix-n-match", "magnustools")),
            account("legacy", "9001", tools=("old-tool",), ssh_keys=("ssh-ed25519 AAAA",)),
        ]
    )

    assert result == {"status": "idle", "generation": 1, "accounts": 2, "memberships": 3}
    with db.session_scope() as session:
        magnus = session.get(ToolforgeAccountProjection, "3067")
        assert magnus is not None
        assert magnus.uid == "magnus"
        assert magnus.developer_username == "Magnus"
        assert magnus.normalized_developer_username == "magnus"
        assert magnus.ldap_created_at == "20130729163514Z"
        assert magnus.wikimedia_global_user_id == "160"
        legacy = session.get(ToolforgeAccountProjection, "9001")
        assert legacy is not None
        assert legacy.wikimedia_global_user_id is None
        assert legacy.ssh_key_count == 1
        assert {(row.uid_number, row.tool_name) for row in session.query(ToolforgeMembershipProjection)} == {
            ("3067", "magnustools"),
            ("3067", "mix-n-match"),
            ("9001", "old-tool"),
        }


def test_failed_cycle_preserves_last_complete_generation():
    toolforge_account_sync.run(loader=lambda: [account("first", "1", tools=("one",))])

    with pytest.raises(toolforge_account_sync.ToolforgeAccountSyncError):
        toolforge_account_sync.run(loader=lambda: [account("broken", "", tools=("two",))])

    with db.session_scope() as session:
        assert {row.uid_number for row in session.query(ToolforgeAccountProjection)} == {"1"}
        assert {(row.uid_number, row.tool_name) for row in session.query(ToolforgeMembershipProjection)} == {
            ("1", "one")
        }
        state = session.get(ToolforgeAccountSyncState, toolforge_account_sync.STATE_KEY)
        assert state is not None
        assert state.status == "error"
        assert state.cycles_completed == 1


def test_successful_next_generation_prunes_removed_rows_and_tracks_renames():
    toolforge_account_sync.run(
        loader=lambda: [
            account(
                "old-shell",
                "1",
                developer_username="OldDeveloper",
                global_id="10",
                tools=("one", "removed"),
            )
        ]
    )
    result = toolforge_account_sync.run(
        loader=lambda: [
            account(
                "new-shell",
                "1",
                developer_username="NewDeveloper",
                global_id="10",
                tools=("one", "added"),
            )
        ]
    )

    assert result["generation"] == 2
    with db.session_scope() as session:
        projected = session.get(ToolforgeAccountProjection, "1")
        assert projected.uid == "new-shell"
        assert projected.developer_username == "NewDeveloper"
        assert {row.tool_name for row in session.query(ToolforgeMembershipProjection)} == {"one", "added"}


def test_missing_developer_account_name_rejects_generation():
    row = account("shell", "1")
    row["cn"] = []

    with pytest.raises(toolforge_account_sync.ToolforgeAccountSyncError, match="developer account name"):
        toolforge_account_sync.run(loader=lambda: [row])


def test_duplicate_uid_number_rejects_the_generation():
    with pytest.raises(toolforge_account_sync.ToolforgeAccountSyncError, match="duplicate"):
        toolforge_account_sync.run(loader=lambda: [account("one", "1"), account("two", "1")])


def group(name: str, *members: str) -> dict:
    return {
        "cn": [f"tools.{name}"],
        "member": [f"uid={member},ou=people,dc=wikimedia,dc=org" for member in members],
    }


def test_tool_group_members_recover_the_memberships_memberof_omits():
    groups = [
        group("magnustools", "magnus"),
        group("mix-n-match", "magnus", "other"),
    ]

    member_dns = toolforge_account_sync.tool_group_member_dns(groups)

    assert member_dns == {
        "magnus": [
            "cn=tools.magnustools,ou=servicegroups,dc=wikimedia,dc=org",
            "cn=tools.mix-n-match,ou=servicegroups,dc=wikimedia,dc=org",
        ],
        "other": ["cn=tools.mix-n-match,ou=servicegroups,dc=wikimedia,dc=org"],
    }


def test_tool_group_members_ignore_service_accounts_and_unnamed_groups():
    groups = [
        {
            "cn": ["tools.magnustools"],
            "member": [
                "uid=tools.magnustools,ou=people,ou=servicegroups,dc=wikimedia,dc=org",
                "uid=magnus,ou=people,dc=wikimedia,dc=org",
            ],
        },
        {"cn": ["project-tools"], "member": ["uid=magnus,ou=people,dc=wikimedia,dc=org"]},
        {"cn": ["tools."], "member": ["uid=magnus,ou=people,dc=wikimedia,dc=org"]},
    ]

    assert toolforge_account_sync.tool_group_member_dns(groups) == {
        "magnus": ["cn=tools.magnustools,ou=servicegroups,dc=wikimedia,dc=org"]
    }


def test_group_membership_projects_a_tool_absent_from_memberof():
    rows = toolforge_account_sync.with_group_memberships(
        [account("magnus", "3067", tools=("mix-n-match",)), account("unrelated", "9001")],
        toolforge_account_sync.tool_group_member_dns([group("magnustools", "Magnus"), group("mix-n-match", "magnus")]),
    )

    toolforge_account_sync.run(loader=lambda: rows)

    with db.session_scope() as session:
        assert {(row.uid_number, row.tool_name) for row in session.query(ToolforgeMembershipProjection)} == {
            ("3067", "magnustools"),
            ("3067", "mix-n-match"),
        }


def test_projection_refresh_joins_toolforge_before_people_reconciliation():
    jobs = (ROOT / "jobs.yaml").read_text(encoding="utf-8")
    deploy = (ROOT / "tools" / "deploy.sh").read_text(encoding="utf-8")
    refresh = (ROOT / "proxy" / "projection_refresh.py").read_text(encoding="utf-8")

    assert "name: projection-refresh" in jobs
    assert "toolforge_account_sync.run" in refresh
    assert refresh.index('report["failurePhase"] = "parallel-sync"') < refresh.index(
        'report["failurePhase"] = "identity-publication"'
    )
    assert "toolforge_account_sync.py" not in deploy


@pytest.mark.parametrize("value", [True, {"name": "Ada"}, [None]])
def test_toolforge_rejects_malformed_attribute_values(value):
    with pytest.raises(toolforge_account_sync.ToolforgeAccountSyncError):
        toolforge_account_sync._normalized({"uid": "ada", "uidNumber": "100", "cn": value})


def _install_directory(monkeypatch, failed_search=None, code=0):
    from types import SimpleNamespace

    from backend import ldap_client

    searches = []
    connection = SimpleNamespace(result={"result": 0}, closed=False)

    def paged_search(base, query, **options):
        assert options["generator"] is True
        stage = "groups" if base == toolforge_account_sync.TOOLFORGE_GROUP_BASE_DN else "accounts"
        searches.append(stage)
        attributes = group("two", "second") if stage == "groups" else account("second", "2")
        if stage == "groups":
            attributes["member"] = attributes["member"][0]
        yield {"type": "searchResEntry", "attributes": attributes}
        # The final LDAP result arrives after the nonempty page.
        connection.result = {"result": code if stage == failed_search else 0, "message": "sensitive details"}

    connection.extend = SimpleNamespace(standard=SimpleNamespace(paged_search=paged_search))
    connection.unbind = lambda: setattr(connection, "closed", True)
    monkeypatch.setattr(ldap_client, "Server", lambda *args, **kwargs: object())
    monkeypatch.setattr(ldap_client, "Connection", lambda *args, **kwargs: connection)
    return connection, searches


@pytest.mark.parametrize(("failed_search", "code"), [("accounts", 3), ("groups", 4)])
def test_partial_ldap_results_preserve_both_projections(monkeypatch, failed_search, code):
    toolforge_account_sync.run(loader=lambda: [account("first", "1", tools=("one",))])
    connection, searches = _install_directory(monkeypatch, failed_search, code)
    with pytest.raises(toolforge_account_sync.ToolforgeAccountSyncError, match="incomplete"):
        toolforge_account_sync.run()

    assert searches == (["accounts"] if failed_search == "accounts" else ["accounts", "groups"])
    assert connection.closed
    with db.session_scope() as session:
        state = session.get(ToolforgeAccountSyncState, toolforge_account_sync.STATE_KEY)
        assert state.status == "error"
        assert state.cycles_completed == 1
        assert "sensitive details" not in state.last_error
        assert {row.uid_number for row in session.query(ToolforgeAccountProjection)} == {"1"}
        assert {(row.uid_number, row.tool_name) for row in session.query(ToolforgeMembershipProjection)} == {("1", "one")}


def test_complete_search_publishes_accounts_and_restored_group_memberships(monkeypatch):
    connection, searches = _install_directory(monkeypatch)
    assert toolforge_account_sync.run() == {"status": "idle", "generation": 1, "accounts": 1, "memberships": 1}
    assert searches == ["accounts", "groups"]
    assert connection.closed
    with db.session_scope() as session:
        assert session.get(ToolforgeMembershipProjection, ("2", "two")) is not None


def test_empty_and_superseded_generations_cannot_prune_last_good_data():
    sync = toolforge_account_sync
    sync.run(loader=lambda: [account("first", "1", tools=("one",))])
    with pytest.raises(sync.ToolforgeAccountSyncError, match="no project members"):
        sync.run(loader=lambda: [])
    with pytest.raises(sync.ToolforgeAccountSyncError, match="generation changed"):
        sync._replace_generation([account("second", "2", tools=("two",))], 3)
    with db.session_scope() as session:
        assert session.get(ToolforgeMembershipProjection, ("1", "one")) is not None
        assert session.get(ToolforgeMembershipProjection, ("2", "two")) is None
        assert session.get(ToolforgeAccountProjection, "2") is None


def test_locked_cli_does_not_read_the_directory(monkeypatch, capsys):
    from contextlib import nullcontext

    monkeypatch.setattr(toolforge_account_sync.job_runner, "database_url", lambda: "sqlite://")
    monkeypatch.setattr(db, "advisory_lock", lambda _name: nullcontext(False))
    monkeypatch.setattr(toolforge_account_sync, "load_ldap_rows", lambda: pytest.fail("unexpected LDAP read"))
    assert toolforge_account_sync.main([]) == 1
    assert '"status": "locked"' in capsys.readouterr().out


@pytest.mark.parametrize(("size", "writes"), [(1, [1]), (23, [23]), (51, [25, 25, 1])])
def test_membership_batches_preserve_first_observation(monkeypatch, size, writes):
    with db.engine().begin() as connection:
        connection.exec_driver_sql("PRAGMA foreign_keys = ON")
    first = utcnow() - timedelta(days=1)
    monkeypatch.setattr(toolforge_account_sync, "utcnow", lambda: first)
    toolforge_account_sync.run(loader=lambda: [account("owner", "1", tools=("tool-0",))])

    monkeypatch.setattr(toolforge_account_sync, "utcnow", utcnow)
    monkeypatch.setattr(toolforge_account_sync, "MEMBERSHIP_BATCH", 25)
    operations = []

    def capture(conn, cursor, statement, params, context, many):
        if "toolforge_membership_projection" in statement and not statement.startswith("DELETE"):
            operations.append((statement.split()[0], len(params) if many else 1))

    event.listen(db.engine(), "before_cursor_execute", capture)
    try:
        tools = tuple(f"tool-{i}" for i in range(size))
        result = toolforge_account_sync.run(loader=lambda: [account("owner", "1", tools=tools)])
    finally:
        event.remove(db.engine(), "before_cursor_execute", capture)

    assert operations == [("INSERT", count) for count in writes]
    assert result["memberships"] == size
    with db.session_scope() as s:
        rows = list(s.query(ToolforgeMembershipProjection))
        assert len(rows) == size
        for row in rows:
            assert row.generation == 2
            assert row.last_seen_at == row.updated_at > first
            assert row.first_seen_at == (first if row.tool_name == "tool-0" else row.last_seen_at)


@pytest.mark.parametrize("dialect", [mysql.dialect(), mariadb.MariaDBDialect()])
def test_membership_mysql_updates_only_current_fields(dialect):
    statement = toolforge_account_sync._membership_upsert(dialect.name)
    update = str(statement.compile(dialect=dialect)).split("ON DUPLICATE KEY UPDATE ")[1]
    assert "generation = VALUES(generation)" in update
    assert "last_seen_at = VALUES(last_seen_at)" in update
    assert not any(key in update for key in ("first_seen_at", "uid_number", "tool_name"))

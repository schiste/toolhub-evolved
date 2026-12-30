# SPDX-License-Identifier: GPL-3.0-or-later
"""Login and provider-grant generations on independent database connections."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from threading import Barrier, Event
from unittest.mock import Mock

import pytest
from flask import Flask
from sqlalchemy import create_engine, select
from sqlalchemy.dialects import mysql
from sqlalchemy.orm import sessionmaker

from backend import db, login_repository, oauth, token_crypto, toolhub
from backend.models import Base, ToolhubToken, User

CALLERS = 10


@pytest.fixture(autouse=True)
def database(tmp_path, monkeypatch):
    engine = create_engine(
        f"sqlite:///{tmp_path / 'accounts.sqlite'}",
        pool_size=CALLERS,
        max_overflow=0,
        connect_args={"timeout": 30},
    )
    Base.metadata.create_all(engine, tables=[User.__table__, ToolhubToken.__table__])
    monkeypatch.setattr(db, "_session_factory", sessionmaker(engine, expire_on_commit=False))
    monkeypatch.setattr(token_crypto, "_fernet", None)
    token_crypto.configure("test-grant-secret")
    yield
    engine.dispose()


def together(operation):
    ready = Barrier(CALLERS, timeout=30)

    def invoke(index):
        ready.wait()
        return operation(index)

    with ThreadPoolExecutor(max_workers=CALLERS) as pool:
        return list(pool.map(invoke, range(CALLERS)))


def login():
    with db.session_scope() as session:
        return login_repository.store_login(session, "42", "Owner").id


def test_first_logins_commit_exactly_one_owner_with_a_coherent_grant():
    def first(index):
        with db.session_scope() as session:
            user = login_repository.store_login(
                session, "42", f"Owner{index}", wikimedia_global_user_id="123" if index == 0 else ""
            )
            toolhub.store_grant(session, user.id, {"access_token": user.username, "refresh_token": f"r{index}"})
            return user.id

    ids = together(first)
    assert len(set(ids)) == 1
    with db.session_scope() as session:
        user = session.scalars(select(User)).one()
        assert user.wikimedia_global_user_id == "123"
        row = session.scalars(select(ToolhubToken)).one()
        assert token_crypto.decrypt(row.access_token) == user.username
        assert token_crypto.decrypt(row.refresh_token) == "r" + user.username.removeprefix("Owner")


def test_first_grants_are_serialized_even_when_no_token_row_exists():
    uid = login()
    together(lambda index: toolhub.save_grant(uid, {"access_token": str(index), "refresh_token": f"r{index}"}))
    grant = toolhub._grant_for_user(uid)
    assert grant.refresh_token == "r" + grant.access_token


def test_atomic_epoch_even_if_each_session_has_loaded_the_old_value():
    uid = login()
    loaded = Barrier(CALLERS, timeout=30)

    def invalidate(_):
        with db.session_scope() as session:
            user = session.get(User, uid)
            assert user.session_epoch == 0
            loaded.wait()
            login_repository.invalidate_sessions(session, uid)

    together(invalidate)
    with db.session_scope() as session:
        assert session.get(User, uid).session_epoch == CALLERS


def test_ten_expired_reads_rotate_once(monkeypatch):
    uid = login()
    toolhub.save_grant(uid, {"access_token": "old", "refresh_token": "initial", "expires_in": -120})
    provider = Mock(return_value={"access_token": "new", "refresh_token": "rotated", "expires_in": 3600})
    monkeypatch.setattr(toolhub, "refresh_grant", provider)
    grants = together(lambda _: toolhub._grant_for_user(uid))
    assert {(grant.access_token, grant.refresh_token) for grant in grants} == {("new", "rotated")}
    provider.assert_called_once_with("initial")


def test_failed_decryption_cannot_revoke_a_replacement_after_transaction_exit(monkeypatch):
    uid = login()
    with db.session_scope() as session:
        session.add(ToolhubToken(user_id=uid, access_token="unreadable"))
    original = db.session_scope

    @contextmanager
    def replace_after_release():
        try:
            with original() as session:
                yield session
        finally:
            monkeypatch.setattr(db, "session_scope", original)
            toolhub.save_grant(uid, {"access_token": "replacement"})

    monkeypatch.setattr(db, "session_scope", replace_after_release)
    with pytest.raises(toolhub.ToolhubAuthError, match="renewed") as caught:
        toolhub._grant_for_user(uid)
    assert isinstance(caught.value.__cause__, token_crypto.GrantDecryptionError)
    assert toolhub._grant_for_user(uid).access_token == "replacement"


def test_replacement_after_expired_refresh_owns_the_final_grant(monkeypatch):
    uid = login()
    toolhub.save_grant(uid, {"access_token": "old", "refresh_token": "expired", "expires_in": -120})
    provider_started = Event()
    replacement_started = Event()

    def rotate(_):
        provider_started.set()
        assert replacement_started.wait(30)
        return {"access_token": "from-refresh", "refresh_token": "rotated"}

    monkeypatch.setattr(toolhub, "refresh_grant", rotate)
    with ThreadPoolExecutor(max_workers=1) as pool:
        inflight = pool.submit(toolhub._grant_for_user, uid)
        assert provider_started.wait(30)
        replacement_started.set()
        toolhub.save_grant(uid, {"access_token": "login", "refresh_token": "fresh"})
        assert inflight.result().access_token == "from-refresh"
    result = toolhub._grant_for_user(uid)
    assert (result.access_token, result.refresh_token) == ("login", "fresh")


def test_missing_owner_cannot_receive_an_orphan_grant():
    uid = login()
    with db.session_scope() as session:
        session.delete(session.get(User, uid))
    with pytest.raises(toolhub.ToolhubAuthError):
        toolhub.save_grant(uid, {"access_token": "late"})
    with db.session_scope() as session:
        assert session.get(ToolhubToken, uid) is None


def test_old_logout_cannot_revoke_next_login():
    app = Flask(__name__)
    app.secret_key = "test-cookie-key"
    app.register_blueprint(oauth.oauth_bp)
    uid = login()
    toolhub.save_grant(uid, {"access_token": "initial"})
    clients = [app.test_client(), app.test_client()]
    for client in clients:
        with client.session_transaction() as session:
            session.update(uid=uid, csrf="token", epoch=0)
    assert clients[0].post("/oauth/logout", data={"csrf": "token"}).status_code == 302
    with db.session_scope() as session:
        assert session.get(ToolhubToken, uid) is None
        assert session.get(User, uid).session_epoch == 1
    assert login() == uid
    toolhub.save_grant(uid, {"access_token": "replacement"})
    assert clients[1].post("/oauth/logout", data={"csrf": "token"}).status_code == 302
    assert toolhub._grant_for_user(uid).access_token == "replacement"
    with db.session_scope() as session:
        assert session.get(User, uid).session_epoch == 1


def test_mysql_first_login_claims_the_unique_subject_before_reading_role():
    session = Mock()
    session.get_bind.return_value.dialect = mysql.dialect()
    existing = User(id=3, wm_sub="42", username="Old", role="admin")
    session.scalars.return_value.one.return_value = existing
    assert login_repository.store_login(session, "42", "Updated") is existing
    statements = [call.args[0] for call in session.method_calls if call[0] in {"execute", "scalars"}]
    seed, locked = (str(stmt.compile(dialect=mysql.dialect())) for stmt in statements)
    assert "ON DUPLICATE KEY UPDATE" in seed
    assert "FOR UPDATE" in locked
    assert existing.role == "admin"
    assert existing.username == "Updated"
    assert login_repository.lock_user(session, existing.id) is session.get.return_value
    assert session.get.call_args.kwargs["with_for_update"] is True

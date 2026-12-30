# SPDX-License-Identifier: GPL-3.0-or-later
"""Check stable signing identities and owner-scoped report reads."""

from base64 import b64encode

import pytest
from flask import Flask
from flask.testing import FlaskClient
from sqlalchemy import event

import backend
from backend import author_repository, db, security
from backend.models import SourceAnalysisReport, ToolAuthorKey, User, utcnow


@pytest.fixture
def viewer() -> tuple[FlaskClient, User]:
    app = Flask(__name__)
    backend.register(
        app,
        db_url="sqlite://",
        secret_key="test-secret",
        trusted_hosts=backend.LOCAL_TRUSTED_HOSTS + backend.DEFAULT_TRUSTED_HOSTS,
    )
    app.config.update(TESTING=True, SESSION_COOKIE_SECURE=False)
    security.clear_rate_limits()
    client = app.test_client()
    with db.session_scope() as session:
        user = User(wm_sub="42", username="Ada")
        session.add(user)
    with client.session_transaction() as tokens:
        tokens.update(uid=user.id, epoch=user.session_epoch, csrf="tok")
    return client, user


@pytest.mark.parametrize("revoked", [True, False])
def test_signing_uses_stable_owner_even_when_a_legacy_key_shares_the_name(
    viewer: tuple[FlaskClient, User], revoked: bool
) -> None:
    client, user = viewer
    with db.session_scope() as session:
        stable = ToolAuthorKey(
            user_id=user.id,
            toolhub_username="OldHandle",
            key_id="release",
            public_key=b64encode(b"1" * 32).decode(),
            revoked_at=utcnow() if revoked else None,
        )
        legacy = ToolAuthorKey(
            toolhub_username=user.username,
            key_id="release",
            public_key=b64encode(b"2" * 32).decode(),
        )
        session.add_all([stable, legacy])
    response = client.post(
        "/v1/toolinfo/signing-payload/",
        json={"keyId": "release", "toolinfo": {"name": "alpha", "title": "Alpha"}},
        headers={"X-CSRF-Token": "tok"},
    )
    assert response.status_code == (404 if revoked else 200)
    with db.session_scope() as session:
        assert author_repository.active_key_count(session, user) == (0 if revoked else 1)
        chosen = author_repository.owned_key(session, user, "release")
        assert chosen is not None and chosen.id == stable.id


def test_foreign_report_is_not_hydrated_for_either_detail_or_review(viewer: tuple[FlaskClient, User]) -> None:
    client, user = viewer
    with db.session_scope() as session:
        other = User(wm_sub="43", username="Bob")
        session.add(other)
        session.flush()
        report = SourceAnalysisReport(user_id=other.id, tool_name="private")
        session.add(report)

    loaded: list[int] = []

    def observe(row: SourceAnalysisReport, _context: object) -> None:
        loaded.append(row.id)

    event.listen(SourceAnalysisReport, "load", observe)
    try:
        path = f"/v1/source-analysis/{report.id}/"
        assert client.get(path).status_code == 404
        assert (
            client.post(
                path + "review/", json={"reviewStatus": "approved"}, headers={"X-CSRF-Token": "tok"}
            ).status_code
            == 404
        )
        assert loaded == []
    finally:
        event.remove(SourceAnalysisReport, "load", observe)

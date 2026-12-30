# SPDX-License-Identifier: GPL-3.0-or-later
"""Subscription tokens cannot supersede a later opt-out or suspension."""

from datetime import datetime

import pytest
from flask import Flask

import backend
import migrate
from backend import db, digest_delivery
from backend.models import DigestSubscription, User


@pytest.fixture()
def subscriber(monkeypatch):
    monkeypatch.setenv("DIGEST_SIGNING_SECRET", "test-secret")
    application = Flask(__name__)
    backend.register(application, db_url="sqlite://", secret_key="test-secret", trusted_hosts=backend.LOCAL_TRUSTED_HOSTS)
    application.config.update(TESTING=True, SESSION_COOKIE_SECURE=False)
    db.init_schema()
    with db.session_scope() as session:
        user = User(wm_sub="91", username="DigestUser", wikimedia_global_user_id="9001")
        session.add(user)
        session.flush()
        subscription = DigestSubscription(user_id=user.id, channel="email", cadence="weekly", active=False)
        session.add(subscription)
        session.flush()
        subscription_id, user_id = subscription.id, user.id
    return application.test_client(), subscription_id, user_id


def send(client, subscription_id, uid, action):
    token = digest_delivery.subscription_token(subscription_id, uid, action)
    response = client.post(f"/v1/digests/subscriptions/{action}/", json={"token": token})
    assert response.status_code == 200
    return response.get_json()["subscription"]


@pytest.mark.parametrize("confirmed", [True, False])
def test_confirmation_replay_after_unsubscribe_cannot_reactivate(subscriber, confirmed):
    if confirmed:
        assert send(*subscriber, "confirm")["active"]
    stopped = send(*subscriber, "unsubscribe")
    assert not stopped["active"]
    assert send(*subscriber, "confirm") == stopped
    assert migrate._confirm_legacy_email_subscriptions() == 0
    assert send(*subscriber, "confirm") == stopped


def test_suspension_is_preserved_including_its_diagnostic(subscriber):
    _, ident, _ = subscriber
    with db.session_scope() as session:
        row = session.get(DigestSubscription, ident)
        row.confirmed_at = datetime(2026, 1, 1)
        row.last_error = "recipient unavailable"
    result = send(*subscriber, "confirm")
    assert not result["active"]
    assert result["lastError"] == "recipient unavailable"


def test_explicit_resubscription_can_replace_a_cancelled_pending_request(subscriber):
    from backend import digest_opt_in

    _, ident, _ = subscriber
    send(*subscriber, "unsubscribe")
    now = datetime(2026, 8, 24)
    with db.session_scope() as session:
        row = session.get(DigestSubscription, ident)
        digest_opt_in.subscribe(row, now)
    assert migrate._confirm_legacy_email_subscriptions() == 0
    assert send(*subscriber, "confirm")["active"]
    with db.session_scope() as session:
        row = session.get(DigestSubscription, ident)
        assert row.confirmed_at == row.updated_at == now
        assert row.last_error is None

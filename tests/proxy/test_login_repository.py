# SPDX-License-Identifier: GPL-3.0-or-later
"""Persistence contracts shared by local and OAuth login."""

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from backend import login_repository
from backend.models import Base


def test_relogin_updates_identity_only_when_provider_supplies_it() -> None:
    engine = create_engine("sqlite://")
    try:
        Base.metadata.create_all(engine)
        with Session(engine) as session, session.begin():
            user = login_repository.store_login(session, "42", "Original")
            uid = user.id
            assert uid is not None
            assert user.wikimedia_global_user_id is None
        with Session(engine) as session, session.begin():
            linked = login_repository.store_login(session, "42", "Updated", wikimedia_global_user_id="160")
            assert linked.id == uid
        with Session(engine) as session, session.begin():
            returning = login_repository.store_login(session, "42", "Renamed")
            assert returning.id == uid
            assert returning.username == "Renamed"
            assert returning.wikimedia_global_user_id == "160"
        with Session(engine) as session:
            stored = login_repository.session_user(session, uid)
            assert stored is not None
            assert stored.wikimedia_global_user_id == "160"
    finally:
        engine.dispose()

# SPDX-License-Identifier: GPL-3.0-or-later
"""Owner locks cover first submission, edits and review."""

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

from backend import db, moderation_repository, tool_repository
from backend.models import ToolHealthTarget, ToolThanks, User


def test_parallel_first_signals_and_review(tmp_path, monkeypatch):
    db.configure(f"sqlite:///{tmp_path}/tools.sqlite")
    db.init_schema()
    with db.session_scope() as s:
        s.add(User(id=1, wm_sub="123", username="Tester"))
    start = Barrier(10)

    def submit(n):
        start.wait(timeout=45)
        with db.session_scope() as s:
            tool_repository.set_thanks(s, "demo", 1, active=True)
            return tool_repository.set_health_target(s, "demo", 1, f"https://example.org/{n}").id

    with ThreadPoolExecutor(max_workers=10) as pool:
        ids = list(pool.map(submit, range(10)))
    assert len(set(ids)) == 1
    with db.session_scope() as s:
        assert s.query(ToolThanks).one().active
        target = s.query(ToolHealthTarget).one()
        reviewed = moderation_repository.moderation_row(s, "health-targets", target.id)
        assert reviewed is target
        reviewed.review_status = "approved"
    with db.session_scope() as s:
        assert tool_repository.set_health_target(s, "demo", 1, "https://example.org/changed").review_status == "pending"
    with db.session_scope() as s:
        monkeypatch.setattr(s.get_bind().dialect, "name", "mariadb")
        assert moderation_repository.moderation_row(s, "health-targets", ids[0]).review_status == "pending"

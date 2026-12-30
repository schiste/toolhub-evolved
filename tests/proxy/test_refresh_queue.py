# SPDX-License-Identifier: GPL-3.0-or-later
"""A reservation belongs to its submission until the refresh worker starts."""

import sys
from concurrent.futures import Future
from functools import partial
from pathlib import Path
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "proxy"))

from backend import graph_payload, tool_summaries  # noqa: E402


@pytest.fixture(params=[graph_payload, tool_summaries], ids=["graph", "summaries"])
def refresh(request, monkeypatch):
    module = request.param
    refreshing = {"other"}
    monkeypatch.setattr(module, "_REFRESHING", refreshing)
    built = []

    if module is graph_payload:
        keys = {"250:project"}
        monkeypatch.setattr(module, "_build_and_store", lambda _limit, _group, key: built.append(key))
        queue = partial(module._queue_refresh, 250, "project", "250:project")
    else:
        keys = {"alpha", "beta"}
        monkeypatch.setattr(module, "refresh", lambda names, _builder: built.extend(names))
        queue = partial(module.queue_refresh, ["alpha", "other", "beta", "alpha"], lambda *_: {})

    jobs = []

    def submit(worker, *args):
        future = Future()
        jobs.append((partial(worker, *args), future))
        return future

    executor = SimpleNamespace(submit=submit)
    monkeypatch.setattr(module, "_EXECUTOR", executor)
    return SimpleNamespace(queue=queue, executor=executor, jobs=jobs, refreshing=refreshing, keys=keys, built=built)


def test_rejected_submission_releases_only_its_keys_and_allows_retry(refresh, monkeypatch):
    # A pool can enqueue work before failing to start a thread. Even if that
    # work later runs, it must not consume the next submission's reservation.
    stale = []

    def reject(worker, *args):
        stale.append(partial(worker, *args))
        raise RuntimeError("thread unavailable")

    with monkeypatch.context() as patch:
        patch.setattr(refresh.executor, "submit", reject)
        with pytest.raises(RuntimeError, match="thread unavailable"):
            refresh.queue()
    assert refresh.refreshing == {"other"}

    refresh.queue()
    refresh.queue()
    [(worker, future)] = refresh.jobs
    stale[0]()
    assert refresh.built == []
    assert refresh.refreshing == refresh.keys | {"other"}
    worker()
    future.set_result(None)
    assert set(refresh.built) == refresh.keys
    assert refresh.refreshing == {"other"}


def test_cancellation_releases_only_unstarted_work(refresh):
    refresh.queue()
    [(_, first)] = refresh.jobs
    assert first.cancel()
    assert refresh.refreshing == {"other"}

    refresh.queue()
    worker, second = refresh.jobs[-1]
    worker()
    # The worker has released its own keys. A new refresh may already own
    # them when the old future's done callback runs.
    refresh.queue()
    second.set_result(None)
    assert refresh.refreshing == refresh.keys | {"other"}
    assert refresh.jobs[-1][1].cancel()
    assert refresh.refreshing == {"other"}

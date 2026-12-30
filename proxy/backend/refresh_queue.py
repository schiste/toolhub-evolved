# SPDX-License-Identifier: GPL-3.0-or-later
"""Hand cache refresh reservations to background workers."""

from __future__ import annotations

from typing import TYPE_CHECKING, ParamSpec

if TYPE_CHECKING:
    from collections.abc import Callable
    from concurrent.futures import Executor, Future
    from threading import Lock

_P = ParamSpec("_P")


def submit_refresh(
    executor: Executor,
    lock: Lock,
    refreshing: set[str],
    keys: tuple[str, ...],
    worker: Callable[_P, None],
    /,
    *args: _P.args,
    **kwargs: _P.kwargs,
) -> None:
    """Roll back only work that has not started. Once started, the worker owns cleanup."""
    pending = True

    def run(*args: _P.args, **kwargs: _P.kwargs) -> None:
        nonlocal pending
        with lock:
            # A thread pool can enqueue work before failing to start a thread.
            if not pending:
                return
            pending = False
        worker(*args, **kwargs)

    def release_pending(_future: Future[None] | None = None) -> None:
        nonlocal pending
        with lock:
            if pending:
                pending = False
                refreshing.difference_update(keys)

    try:
        future = executor.submit(run, *args, **kwargs)
    except BaseException:
        release_pending()
        raise
    if future is not None:  # Synchronous executors can run the worker inline.
        future.add_done_callback(release_pending)

# SPDX-License-Identifier: GPL-3.0-or-later
"""A stale guard cannot publish or clean up another invocation's files."""

import os
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from tools.check_job_guard import GUARD, violations


def test_rejects_unscoped_lease_operations():
    unsafe = """
mkdir "$LOCK_DIR"
touch -c "$LOCK_DIR"
rm -f "$RUN_FILE"
rm -f "$STATE_FILE"
SUMMARY_FILE="$STATE_DIR/$JOB_NAME.summary.json"
echo "$started" > "$RUN_FILE"
mv "$tmp" "$STATE_FILE"
"""
    assert len(violations(unsafe)) == 7
    assert violations(GUARD.read_text()) == []


def start(root, script, **overrides):
    env = {
        **os.environ,
        "TOOLHUB_JOB_GUARD_DIR": str(root),
        "TOOLHUB_JOB_GUARD_HEARTBEAT_SECONDS": "0",
        "TOOLHUB_DB_URL": "",
        **overrides,
    }
    return subprocess.Popen(
        ["sh", str(GUARD), "--job-name", "example", "--stale-after", "60", "--", "sh", "-c", script],
        cwd=root,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )


def wait_for(predicate):
    deadline = time.monotonic() + 15
    while not predicate():
        assert time.monotonic() < deadline
        time.sleep(0.02)


def age(lock):
    stamp = time.time() - 600
    os.utime(lock, (stamp, stamp))


def test_ten_contenders_observing_the_same_stale_lock_choose_one_owner(tmp_path):
    lock = tmp_path / ".example.lock"
    lock.mkdir()
    (lock / "owner.earlier").mkdir()
    (lock / "pulse.owner.earlier.4").mkdir()
    age(lock)
    # Force all ten contenders to read the old timestamp before any may reclaim.
    stat = tmp_path / "stat"
    stat.write_text("""#!/bin/sh
stamp=$(/usr/bin/stat "$@") || exit 1
touch "observed.$$"
while [ ! -f proceed ]; do /bin/sleep 0.02; done
printf '%s\n' "$stamp"
""")
    stat.chmod(0o755)
    contenders = [
        start(
            tmp_path,
            "echo run >> runs; while [ ! -f release ]; do /bin/sleep 0.02; done",
            PATH=f"{tmp_path}:{os.environ['PATH']}",
        )
        for _ in range(10)
    ]
    try:
        wait_for(lambda: len(list(tmp_path.glob("observed.*"))) == 10)
        (tmp_path / "proceed").touch()
        wait_for(
            lambda: (
                sum(p.poll() is not None for p in contenders) >= 9
                or ((tmp_path / "runs").exists() and len((tmp_path / "runs").read_text().splitlines()) > 1)
            )
        )
        wait_for(lambda: (tmp_path / "runs").exists())
        assert (tmp_path / "runs").read_text().splitlines() == ["run"]
    finally:
        (tmp_path / "proceed").touch()
        (tmp_path / "release").touch()
        for process in contenders:
            process.wait(timeout=10)
    assert all(process.returncode == 0 for process in contenders)
    assert not lock.exists()
    assert not list(tmp_path.glob(".example.claim.*"))


def test_late_owner_cannot_publish_or_clear_successor_metadata(tmp_path):
    state = tmp_path / "example.state"
    state.write_text("failure_streak=1\n")
    lock = tmp_path / ".example.lock"
    runner = tmp_path / "record"
    runner.write_text("#!/bin/sh\necho recorded >> recorded\n")
    runner.chmod(0o755)
    old = start(
        tmp_path,
        "touch old; while [ ! -f finish_old ]; do sleep 0.02; done; exit 7",
        TOOLHUB_DB_URL="configured",
        TOOLHUB_JOB_RUN_PYTHON=str(runner),
    )
    successor = None
    try:
        wait_for(lambda: (tmp_path / "old").exists())
        age(lock)
        successor = start(
            tmp_path,
            'echo new > "$TOOLHUB_JOB_SUMMARY_FILE"; '
            'echo "$TOOLHUB_JOB_SUMMARY_FILE" > current; '
            "while [ ! -f finish_new ]; do sleep 0.02; done",
        )
        wait_for(lambda: (tmp_path / "current").exists())
        current = Path((tmp_path / "current").read_text().strip())
        run_file = tmp_path / ".example.run"
        started = run_file.read_bytes()
        (tmp_path / "finish_old").touch()
        assert old.wait(timeout=10) == 7
        assert state.read_text() == "failure_streak=1\n"
        assert not (tmp_path / "recorded").exists()
        assert lock.is_dir()
        assert run_file.read_bytes() == started
        assert current.read_text() == "new\n"
    finally:
        (tmp_path / "finish_old").touch()
        (tmp_path / "finish_new").touch()
        old.wait(timeout=10)
        if successor:
            successor.wait(timeout=10)
    assert successor.returncode == 0
    assert "failure_streak=0" in state.read_text()
    assert not lock.exists()
    assert not run_file.exists()


def test_a_heartbeat_after_the_age_read_cancels_the_reclaim(tmp_path):
    lock = tmp_path / ".example.lock"
    lock.mkdir()
    owner = lock / "owner.initial"
    owner.mkdir()
    pulse = lock / "pulse.owner.initial.0"
    pulse.mkdir()
    age(lock)
    stat = tmp_path / "stat"
    stat.write_text("""#!/bin/sh
stamp=$(/usr/bin/stat "$@") || exit 1
mv .example.lock/pulse.owner.initial.0 .example.lock/pulse.owner.initial.1
printf '%s\n' "$stamp"
""")
    stat.chmod(0o755)
    contender = start(tmp_path, "touch ran", PATH=f"{tmp_path}:{os.environ['PATH']}")
    assert contender.wait(timeout=10) == 0
    assert not (tmp_path / "ran").exists()
    assert owner.is_dir()
    assert (lock / "pulse.owner.initial.1").is_dir()


def test_old_heartbeat_and_exit_leave_a_successor_untouched(tmp_path):
    lock = tmp_path / ".example.lock"
    live = start(
        tmp_path,
        "touch live; while [ ! -f done ]; do /bin/sleep 0.02; done",
        TOOLHUB_JOB_GUARD_HEARTBEAT_SECONDS="1",
    )
    try:
        wait_for(lambda: (tmp_path / "live").exists())
        lock.rename(tmp_path / "retired")
        lock.mkdir()
        (lock / "owner.successor").mkdir()
        pulse = lock / "pulse.owner.successor.3"
        pulse.mkdir()
        age(lock)
        original = lock.stat().st_mtime_ns
        time.sleep(2)
    finally:
        (tmp_path / "done").touch()
        live.wait(timeout=10)
    assert live.returncode == 0
    assert lock.stat().st_mtime_ns == original
    assert pulse.is_dir()

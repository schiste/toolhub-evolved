# SPDX-License-Identifier: GPL-3.0-or-later
"""Repository ranking must avoid a queue scan or a catalog sort per candidate."""

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from tools.check_worker_cpu import violations


@pytest.mark.parametrize(
    ("stage", "body"),
    [
        ("_retain_earliest", "worst = max(range(len(bucket)), key=lambda i: bucket[i])"),
        ("_retain_earliest", "bucket.remove(min(bucket))"),
        ("_retain_earliest", "for candidate in bucket: consider(candidate)"),
        ("_retain_earliest", "bucket.sort()"),
        ("_retain_earliest", "heapq.heapify(bucket)"),
        ("candidate_tools", "for row in rows: candidates.append(row)"),
        ("candidate_tools", "for row in rows: sorted(candidates)"),
        ("candidate_tools", "for row in rows: _earliest_first(candidates)"),
        ("partition_candidates", "for row in rows: backlog.sort()"),
        ("partition_candidates", "for row in rows: refresh.remove(max(refresh))"),
        ("partition_candidates", "return sorted(s.execute(statement))[:depth]"),
    ],
)
def test_repeated_ranking(tmp_path, stage, body):
    path = tmp_path / "repository_scan.py"
    path.write_text(f"def {stage}():\n    {body}\n")
    errors = list(violations(path))
    assert len(errors) == 1
    assert errors[0].startswith(f"{path}:2 {stage}:")


def test_one_final_sort_and_scalar_limits(tmp_path):
    path = tmp_path / "repository_scan.py"
    path.write_text(
        """
DEPTH = 500

def _retain_earliest(bucket, item, depth):
    if len(bucket) < depth:
        heapq.heappush(bucket, item)
    else:
        heapq.heappushpop(bucket, item)

def candidate_tools(limit):
    for row in s.execute(statement):
        _retain_earliest(candidates, row, max(1, limit))
    return sorted(candidates)

def partition_candidates(depth):
    for row in rows:
        _retain_earliest(backlog, row, min(depth, 500))
    return tuple(sorted(bucket) for bucket in (backlog, refresh))

def unrelated():
    for item in rows:
        values.append(sorted(item))
"""
    )
    assert not list(violations(path))

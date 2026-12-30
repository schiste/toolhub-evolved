# SPDX-License-Identifier: GPL-3.0-or-later
"""Exercise the state check without booting workers."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from tools.check_lifecycles import violations


def test_boolean_fields_and_distinct_scopes(tmp_path):
    module = tmp_path / "example.py"
    module.write_text("""class Job:
    is_pending: Mapped[bool]
    isProcessed = False
    failed: bool
    read_only = True
def run(is_done: bool):
    error = False
    def other():
        loading = True
""")
    assert violations(module) == [f"{module}:2 lifecycle flags: failed, isProcessed, is_pending"]


def test_literal_overwrite_and_guarded_assignment(tmp_path):
    module = tmp_path / "digest_delivery.py"
    module.write_text('row.status = "retry"\nrow.status = transition(row.status, event)\n')
    assert len(violations(module)) == 1

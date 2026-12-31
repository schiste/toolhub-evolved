# SPDX-License-Identifier: GPL-3.0-or-later
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from tools.check_lookup_cpu import violations


def test_repeated_reads_and_controls():
    source = """
def target():
    wanted = set(rows)
    owners = public_identity_ids(s, ids)
    for row in rows:
        if row in wanted and row in owners:
            continue
        public_identity_ids(s)
        folded = {name.casefold() for name in names}
        selected = [v for v in provenance.get(field, []) if v == row]
        if row in set(requested):
            re.search(pattern, row)
"""
    assert {line for line, _ in violations(source, "target")} == {8, 9, 10, 11, 12}
    assert not list(violations(source, "other"))

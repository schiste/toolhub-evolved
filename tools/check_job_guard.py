# SPDX-License-Identifier: GPL-3.0-or-later
"""Reject shell operations that could write through a successor's lease."""

import re
import sys
from pathlib import Path

GUARD = Path(__file__).with_name("job_guard.sh")
UNFENCED = re.compile(
    r"\btouch\b[^;|&]*\$LOCK_DIR\b"
    r"|\brm\s+[^;|&]*\$(?:RUN_FILE|STATE_FILE)\b"
    r'|>\s*["\']?\$(?:RUN_FILE|STATE_FILE)\b'
    r'|\bSUMMARY_FILE=["\']?\$STATE_DIR\b'
    r'|\bmkdir\s+["\']?\$LOCK_DIR\b'
)


def violations(source: str) -> list[str]:
    errors = []
    for number, line in enumerate(source.splitlines(), start=1):
        command = line.strip()
        if command.startswith("#"):
            continue
        if UNFENCED.search(command):
            errors.append(f"job_guard.sh:{number} operation bypasses the unique lock owner")
        if re.search(r"\bmv\s+.*\$(?:STATE_FILE|RUN_FILE)\b", command) and "$OWNER/" not in command:
            errors.append(f"job_guard.sh:{number} rename must use an owner-scoped path")
    return errors


if __name__ == "__main__":
    findings = violations(GUARD.read_text(encoding="utf-8"))
    for finding in findings:
        sys.stderr.write(f"{finding}\n")
    raise SystemExit(bool(findings))

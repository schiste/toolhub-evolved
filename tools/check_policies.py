# SPDX-License-Identifier: GPL-3.0-or-later
"""Reject independent write diagnostic and live overlay policies."""

import re
from pathlib import Path

_LOOKUP = re.compile(r"\bselect\s*\(\s*ToolOverlay\s*[,)]")
_DIAGNOSTICS = re.compile(
    r"""[(\[{]\s*["'](?:lastError|last_error)["']\s*,\s*["'](?:toolhubResponse|last_toolhub_response|validationErrors|validation_errors)["']"""
)


def violations(path):
    source = path.read_text(encoding="utf-8")
    errors = []
    for pattern, message, token in (
        (_LOOKUP, "use live_overlays for active records", "ToolOverlay"),
        (_DIAGNOSTICS, "use shared diagnostic keys", "last"),
    ):
        if token not in source or (
            pattern is _DIAGNOSTICS and "lastError" not in source and "last_error" not in source
        ):
            continue
        for match in pattern.finditer(source):
            line = source.count("\n", 0, match.start()) + 1
            if pattern is _LOOKUP:
                # The unique key covers deleted rows. The write path must
                # reuse that slot, while the read policy excludes it.
                owner = re.findall(r"^def (\w+)\(", source[: match.start()], re.M)
                if owner and (path.name, owner[-1]) in {
                    ("overlay_repository.py", "live_overlays"),
                    ("write_persistence.py", "store_tool_overlay_fallback"),
                }:
                    continue
            elif path.name == "write_policy.py":
                continue
            errors.append(f"{path}:{line} {message}")
    return errors


if __name__ == "__main__":
    findings = [error for path in sorted(Path("proxy/backend").rglob("*.py")) for error in violations(path)]
    for finding in findings:
        print(finding)
    raise SystemExit(bool(findings))

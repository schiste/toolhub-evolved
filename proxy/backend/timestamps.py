# SPDX-License-Identifier: GPL-3.0-or-later
"""UTC timestamp representation shared by worker snapshots and HTTP responses."""

from datetime import datetime


def iso(dt: datetime | None) -> str:
    """Naive-UTC column value → ISO-8601 with the Z suffix the SPA emits."""
    return dt.isoformat(timespec="seconds") + "Z" if dt else ""

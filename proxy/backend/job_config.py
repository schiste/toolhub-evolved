# SPDX-License-Identifier: GPL-3.0-or-later
"""Small, dependency-free helpers for environment-backed job settings."""

from __future__ import annotations

import os


def env_int(name: str, default: int) -> int:
    """Return an integer environment setting, falling back on invalid input."""
    try:
        return int(os.environ.get(name, str(default)))
    except ValueError:
        return default


def env_float(name: str, default: float) -> float:
    """Return a float environment setting, falling back on invalid input."""
    try:
        return float(os.environ.get(name, str(default)))
    except ValueError:
        return default


def strict_int(name: str, default: int) -> int:
    """Use the default only when absent. Reject malformed or empty CLI values."""
    return int(os.environ.get(name, default))


def strict_float(name: str, default: float) -> float:
    """Use the default only when absent. Reject malformed or empty CLI values."""
    return float(os.environ.get(name, default))


def enabled(name: str) -> bool:
    """Require the exact opt-in used by repository scans."""
    return os.environ.get(name) == "1"


def optional_text(name: str) -> str | None:
    """Distinguish a missing setting from an explicitly empty one."""
    return os.environ.get(name)


def wiki_override(name: str) -> list[str]:
    """Preserve caller order and ignore blank wiki names."""
    return [wiki.strip() for wiki in os.environ.get(name, "").split(",") if wiki.strip()]


def full_userscript_sweep() -> bool:
    """Accept textual boolean values for the userscript job."""
    return os.environ.get("USERSCRIPT_SWEEP", "").strip().lower() in {"1", "true", "yes"}


def git_environment() -> dict[str, str]:
    """Pass only executable search, temporary directory and locale settings to Git."""
    names = ("PATH", "TMPDIR", "TMP", "TEMP", "LANG", "LC_ALL", "LC_CTYPE")
    return {
        **{name: os.environ[name] for name in names if name in os.environ},
        "GIT_CONFIG_NOSYSTEM": "1",
        "GIT_CONFIG_GLOBAL": os.devnull,
        "GIT_NO_LAZY_FETCH": "1",
        "GIT_TERMINAL_PROMPT": "0",
    }

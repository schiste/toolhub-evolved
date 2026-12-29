# SPDX-License-Identifier: GPL-3.0-or-later
# ruff: noqa: INP001, PLR2004, S101 - direct assertions cover fallback contracts
"""Tests for environment-backed job settings."""

import pytest

from backend import job_config
from backend.job_config import env_float, env_int


def test_env_int_falls_back_on_invalid_value(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("TOOLHUB_TEST_INT", "not-an-integer")

    assert env_int("TOOLHUB_TEST_INT", 7) == 7


def test_env_float_falls_back_on_invalid_value(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("TOOLHUB_TEST_FLOAT", "not-a-float")

    assert env_float("TOOLHUB_TEST_FLOAT", 1.5) == 1.5


def test_git_environment_isolates_service_secrets(monkeypatch: pytest.MonkeyPatch) -> None:

    monkeypatch.setenv("PATH", "/bin")
    monkeypatch.setenv("TOOLHUB_SECRET_KEY", "service-sentinel")
    monkeypatch.setenv("GIT_CONFIG_COUNT", "5")
    monkeypatch.setenv("GIT_ASKPASS", "other-command")
    child = job_config.git_environment()
    assert child["PATH"] == "/bin"
    assert child["GIT_NO_LAZY_FETCH"] == child["GIT_CONFIG_NOSYSTEM"] == "1"
    assert child["GIT_TERMINAL_PROMPT"] == "0"
    assert {"TOOLHUB_SECRET_KEY", "GIT_CONFIG_COUNT", "GIT_ASKPASS"}.isdisjoint(child)


def test_strict_job_numbers_only_default_on_absence(monkeypatch: pytest.MonkeyPatch) -> None:
    name = "TOOLHUB_TEST_NUMBER"
    monkeypatch.delenv(name, raising=False)
    assert job_config.strict_int(name, 7) == 7
    assert job_config.strict_float(name, 1.5) == 1.5
    monkeypatch.setenv(name, "0")
    assert job_config.strict_int(name, 7) == 0
    assert job_config.strict_float(name, 1.5) == 0.0
    for value in ("", "invalid"):
        monkeypatch.setenv(name, value)
        with pytest.raises(ValueError, match=r"invalid literal|could not convert"):
            job_config.strict_int(name, 7)
        with pytest.raises(ValueError, match=r"invalid literal|could not convert"):
            job_config.strict_float(name, 1.5)


def test_job_flags_preserve_distinct_spellings(monkeypatch: pytest.MonkeyPatch) -> None:
    name = "USERSCRIPT_SWEEP"
    monkeypatch.delenv(name, raising=False)
    assert job_config.optional_text(name) is None
    for value in ("", "0", "false", "no", "on"):
        monkeypatch.setenv(name, value)
        assert not job_config.full_userscript_sweep()
        assert not job_config.enabled(name)
        assert job_config.optional_text(name) == value
    for value in ("1", "True", " YES "):
        monkeypatch.setenv(name, value)
        assert job_config.full_userscript_sweep()
        assert job_config.enabled(name) == (value == "1")


def test_wiki_override_skips_blanks_without_reordering(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GADGET_WIKIS", " enwiki, ,frwiki,enwiki,")
    assert job_config.wiki_override("GADGET_WIKIS") == ["enwiki", "frwiki", "enwiki"]

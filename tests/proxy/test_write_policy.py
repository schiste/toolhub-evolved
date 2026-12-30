# SPDX-License-Identifier: GPL-3.0-or-later
"""Persistence decisions do not need a Flask application or database."""

from backend import write_policy


def test_success_does_not_consult_local_permissions():
    def unexpected():
        raise AssertionError("an official write already succeeded")

    assert write_policy.persistence(succeeded=True, can_fallback=unexpected) == "official"


def test_failed_writes_require_positive_permission():
    assert write_policy.persistence(succeeded=False, can_fallback=lambda: False) == "reject"
    assert write_policy.persistence(succeeded=False, can_fallback=lambda: True) == "fallback"

# SPDX-License-Identifier: GPL-3.0-or-later
"""Diagnostics must never retain sensitive exceptions."""

from flask import Flask, g

from backend.failure_reporting import report_failure


def test_private_failure(caplog):
    with Flask(__name__).test_request_context("/?token=private-marker"):
        g.toolhub_request_id = "request-123"
        try:
            raise RuntimeError("private-marker")
        except RuntimeError:
            report_failure("test.read")
    record = caplog.records[-1]
    assert record.request_id == "request-123"
    assert record.failure_operation == "test.read"
    assert record.error_type == "RuntimeError"
    assert "private-marker" not in repr(vars(record))
    assert record.exc_info is None


def test_background_status(caplog):
    report_failure("test.invalid_response")
    record = caplog.records[-1]
    assert record.request_id is None
    assert record.error_type == "unavailable"


def test_unreadable_optional_files(monkeypatch, caplog):
    from pathlib import Path

    from backend import job_catalog, wiki_replica

    def denied(*args, **kwargs):
        raise PermissionError("secret-path")

    monkeypatch.setattr(Path, "read_text", denied)
    assert job_catalog.load() == []
    assert wiki_replica.credentials() is None
    assert [r.failure_operation for r in caplog.records] == ["job_catalog.load", "wiki_replica.credentials"]
    assert "secret-path" not in caplog.text

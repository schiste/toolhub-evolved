# SPDX-License-Identifier: GPL-3.0-or-later
"""Bounded diagnostics for recoverable failures without exception text or payloads."""

import logging
import sys
from typing import LiteralString

from flask import g, has_request_context

_LOG = logging.getLogger(__name__)


def report_failure(operation: LiteralString) -> None:
    """Identify a failed operation without recording private request or upstream data."""
    error = sys.exception()
    error_type = type(error).__name__ if error is not None else "unavailable"
    request_id = getattr(g, "toolhub_request_id", None) if has_request_context() else None
    _LOG.warning(
        "operation_failed operation=%s error_type=%s",
        operation,
        error_type,
        extra={"failure_operation": operation, "error_type": error_type, "request_id": request_id},
    )

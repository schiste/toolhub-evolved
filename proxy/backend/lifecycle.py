# SPDX-License-Identifier: GPL-3.0-or-later
"""Shared error for an event that cannot apply to the current domain state."""


class InvalidStateTransitionError(ValueError):
    """The supplied event is invalid for this state or generation."""

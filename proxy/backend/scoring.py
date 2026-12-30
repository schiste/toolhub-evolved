# SPDX-License-Identifier: GPL-3.0-or-later
"""Shared percentage bounds and labels for tool health and source evidence."""

HEALTH_GRADE_STRONG = 85


HEALTH_GRADE_GOOD = 70


HEALTH_GRADE_ATTENTION = 50


def score_grade(score: int | None) -> str:
    if score is None:
        return "unknown"
    if score >= HEALTH_GRADE_STRONG:
        return "strong"
    if score >= HEALTH_GRADE_GOOD:
        return "good"
    if score >= HEALTH_GRADE_ATTENTION:
        return "needs-attention"
    return "high-risk"


def bounded_score(value: int) -> int:
    return max(0, min(100, value))

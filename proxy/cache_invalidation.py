# SPDX-License-Identifier: GPL-3.0-or-later
"""Scheduled shared API cache invalidation from Toolhub recent changes.

This job keeps recent-change polling out of user-facing /api/* requests. It
polls official Toolhub's recent feed, stores the latest marker in ToolsDB via
backend.api_cache, invalidates only affected anonymous GET cache rows, then
prewarms high-traffic rows so the next user request can hit shared cache.
"""

import sys

import requests

import cache_prewarm
from backend import api_cache, job_runner, outbound, recent_owners
from backend.failure_reporting import report_failure

UPSTREAM = "https://toolhub.wikimedia.org"
RECENT_INVALIDATION_URL = f"{UPSTREAM}/api/recent/?page_size=50"
UA = "toolhub-evolved-cache-invalidator/1.0 (https://toolhub-evolved.toolforge.org; christophe@aeptus.com)"
TIMEOUT = 10


def fetch_recent_change_rows(session: requests.Session | None = None) -> list[dict[str, object]]:
    """Fetch Toolhub's newest recent rows for cache invalidation only."""
    with outbound.managed_session(session) as http:
        try:
            upstream = http.get(
                RECENT_INVALIDATION_URL,
                headers={"User-Agent": UA, "Accept": "application/json"},
                timeout=TIMEOUT,
                allow_redirects=False,
            )
        except requests.RequestException:
            report_failure("cache_invalidation.fetch_recent_change_rows")
            return []
        try:
            if not upstream.ok:
                report_failure("cache_invalidation.status")
                return []
            try:
                payload = upstream.json()
            except ValueError:
                report_failure("cache_invalidation.json")
                return []
            results = payload.get("results") if isinstance(payload, dict) else None
            if not isinstance(results, list):
                report_failure("cache_invalidation.shape")
                return []
            return [row for row in results if isinstance(row, dict)]
        finally:
            outbound.close_response(upstream)


def run_once(session: requests.Session | None = None) -> int:
    """Poll recent changes once and invalidate affected shared cache rows."""
    return api_cache.maybe_poll_recent_changes(lambda: fetch_recent_change_rows(session))


def main() -> int:
    """Jobs-framework entrypoint: invalidate changed rows, then prewarm hot reads."""

    def body() -> None:
        removed = run_once()
        api_purged = api_cache.purge_expired()
        purged = recent_owners.purge_expired()
        sys.stdout.write(
            f"cache-invalidation: {removed} rows invalidated, {api_purged} API cache rows purged, "
            f"{purged} owner rows purged\n"
        )
        sys.stdout.write(f"{cache_prewarm.run_once().log_line()}\n")

    return job_runner.run_job("api-cache-invalidator", body)


if __name__ == "__main__":  # pragma: no cover - job entrypoint, exercised via main() in tests
    raise SystemExit(main())

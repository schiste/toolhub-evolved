# SPDX-License-Identifier: GPL-3.0-or-later
"""Server-side toolinfo crawler (Toolforge Jobs framework; see jobs.yaml).

Fetches every registered toolinfo.json URL (the union across users), validates
the records, and upserts them as locally-registered tools attributed to the
user who registered the URL. Per the resolved data architecture
(docs/PRODUCTION.md §0), a name that already exists upstream on Toolhub is
skipped: the live API stays that record's source of truth — we never store a
shadow copy of upstream data. That skip is a successful outcome, so it is
reported separately from `errors`, which alone decides the run verdict and the
exit code the job guard counts failures from.
"""

import sys

import requests
from sqlalchemy import and_, false, func, literal, select, union_all, update
from sqlalchemy.orm import Session

from backend import db, job_runner, json_boundary, outbound
from backend.author_claims import SignedToolinfoProvider
from backend.models import CrawlerRun, CrawlerUrl, ToolRecord, User, utcnow
from backend.sync import REVIEW_APPROVED, SOURCE_LOCAL, SYNC_ERROR, SYNC_EVOLVED_REAL
from backend.toolinfo_discovery import normalize_record

UPSTREAM_TOOL = "https://toolhub.wikimedia.org/api/tools/"
UA = "toolhub-evolved-crawler/1.0 (https://toolhub-evolved.toolforge.org; christophe@aeptus.com)"
TIMEOUT = 20  # upstream_state only; registered-URL fetches use outbound.STRICT_PUBLIC
MAX_ITEMS_PER_URL = 200
_CALLER = outbound.Caller(
    user_agent=UA,
    accept="application/json",
    scheme_error="only https toolinfo URLs are crawled",
)
HTTP_NOT_FOUND = 404
HTTP_OK = 200
HTTP_MULTIPLE_CHOICES = 300
SIGNED_TOOLINFO_PROVIDER = SignedToolinfoProvider()

# What the official Toolhub told us about a name, and how we report the outcome.
UPSTREAM_PRESENT = "present"
UPSTREAM_ABSENT = "absent"
UPSTREAM_UNREACHABLE = "unreachable"
BUCKET_SKIPPED = "skipped"  # healthy no-op: leaves run.ok True, exit 0
BUCKET_ERROR = "error"  # fails the run, and counts toward the job guard's streak


def _fetch_json(session: requests.Session, url: str) -> object:
    """GET a registered toolinfo URL under the strict public-fetch policy.

    Registered URLs are user-supplied, so this must never become an SSRF probe of
    the Toolforge network. The guarantees — https only, non-public addresses
    refused, redirects refused, body capped — live in backend.outbound.
    """
    body = outbound.fetch_bounded(session, url, policy=outbound.STRICT_PUBLIC, caller=_CALLER)
    return json_boundary.decode(body.decode("utf-8"))


def upstream_state(session: requests.Session, name: str) -> str:
    """Ask the official Toolhub whether it already has this tool name.

    Three answers, not two: a confirmed hit, a confirmed miss, and "we could not
    ask". Only a confirmed miss may be ingested — that is what stops a Toolhub
    outage from making us shadow an upstream record — but the two non-miss cases
    are not equally healthy, so classify_upstream() reports them separately.

    An outage does not only arrive as a RequestException. Toolhub answers 429
    when it is rate-limiting us and 5xx when it is unwell, and both used to fall
    through to UPSTREAM_PRESENT here — reporting "exists upstream on Toolhub"
    about a name nobody managed to look up. Only a 2xx is a confirmed hit; every
    other status is a failure to ask, which is what UPSTREAM_UNREACHABLE means.
    """
    try:
        resp = session.get(f"{UPSTREAM_TOOL}{name}/", headers={"User-Agent": UA}, timeout=TIMEOUT)
    except requests.RequestException:
        return UPSTREAM_UNREACHABLE
    try:
        if resp.status_code == HTTP_NOT_FOUND:
            return UPSTREAM_ABSENT
        if HTTP_OK <= resp.status_code < HTTP_MULTIPLE_CHOICES:
            return UPSTREAM_PRESENT
        return UPSTREAM_UNREACHABLE
    finally:
        outbound.close_response(resp)


def classify_upstream(state: str, name: str) -> tuple[str, str] | None:
    """Decide how one upstream answer is reported: (bucket, message), or None to ingest.

    Return None only for UPSTREAM_ABSENT — the sole state where storing a local
    record is correct. For the other two, return BUCKET_SKIPPED for an outcome
    that should leave the run green, or BUCKET_ERROR for one that should fail the
    run and count toward the job guard's three-strike disable.

    UPSTREAM_UNREACHABLE stays BUCKET_SKIPPED deliberately: routing it to
    BUCKET_ERROR would restore the three-strike disable this bucket split was
    introduced to stop. What made the old behaviour dangerous was not the green
    verdict but that an outage was indistinguishable from a quiet run, so the
    caller counts unreachable answers separately and reports them on the run
    summary line. A green run that skipped everything for want of an upstream
    now says so.
    """
    if state == UPSTREAM_ABSENT:
        return None
    if state == UPSTREAM_PRESENT:
        return BUCKET_SKIPPED, f"{name}: exists upstream on Toolhub — skipped (live API is source of truth)"
    return BUCKET_SKIPPED, f"{name}: upstream check unavailable — skipped (never shadow an upstream record)"


def _store_feed(
    s: Session, owner_id: int, accepted: list[tuple[str, dict[str, object]]], counts: dict[str, int]
) -> None:
    """Resolve all accepted names in one read while preserving feed order."""
    if not accepted:
        return
    names = list(dict.fromkeys(name for name, _ in accepted))
    # Seed with the real column so MariaDB compares both incoming and stored
    # names using the table collation. The feed cap bounds the parameter count.
    requested = union_all(
        select(ToolRecord.tool_name.label("name"), literal(-1).label("pos")).where(false()),
        *(select(literal(name), literal(pos)) for pos, name in enumerate(names)),
    ).subquery()
    first = func.min(requested.c.pos).over(partition_by=requested.c.name)
    lookup = (
        select(requested.c.pos, first, ToolRecord)
        .select_from(requested)
        .outerjoin(ToolRecord, and_(ToolRecord.user_id == owner_id, ToolRecord.tool_name == requested.c.name))
    )
    keys: dict[str, int] = {}
    records: dict[int, ToolRecord | None] = {}
    for match in s.execute(lookup):
        pos, key, row = match[0], match[1], match[2]
        keys[names[pos]] = key
        records[key] = row
    for name, record in accepted:
        key = keys[name]
        existing = records[key]
        if existing is None:
            existing = ToolRecord(tool_name=name, user_id=owner_id)
            records[key] = existing
            s.add(existing)
            counts["added"] += 1
        else:
            counts["updated"] += 1
        existing.record = record
        existing.modified_at = utcnow()
        existing.visibility = "public"
        existing.source = SOURCE_LOCAL
        existing.sync_status = SYNC_EVOLVED_REAL
        existing.review_status = REVIEW_APPROVED
        if existing.created_by_user_id is None:
            existing.created_by_user_id = owner_id
        existing.last_error = None


def _ingest_items(  # noqa: PLR0913, PLR0917 - signed-toolinfo evidence needs the source URL plus crawl state.
    items: list,
    owner_id: int,
    toolinfo_url: str,
    session: requests.Session,
    counts: dict[str, int],
    errors: list[str],
    skipped: list[str],
) -> None:
    affected_names: set[str] = set()
    with db.session_scope() as s:
        owner = s.get(User, owner_id)
        accepted: list[tuple[str, dict[str, object]]] = []
        for item in items[:MAX_ITEMS_PER_URL]:
            record = normalize_record(item) if isinstance(item, dict) else None
            if record is None:
                errors.append("invalid item (missing name/title/description/url)")
                continue
            name = str(item["name"])
            if owner is not None:
                SIGNED_TOOLINFO_PROVIDER.verify(s, owner, toolinfo=item, evidence_url=toolinfo_url)
                affected_names.add(name)
            state = upstream_state(session, name)
            verdict = classify_upstream(state, name)
            if verdict is not None:
                bucket, message = verdict
                if state == UPSTREAM_UNREACHABLE:
                    counts["unreachable"] += 1
                (errors if bucket == BUCKET_ERROR else skipped).append(message)
                continue
            accepted.append((name, record))
        _store_feed(s, owner_id, accepted, counts)
    if affected_names:
        from backend.people_reconcile import enqueue_tool_names  # noqa: PLC0415 - avoid crawler startup cycles.

        enqueue_tool_names(sorted(affected_names), reason="toolinfo_ingestion")


def run_crawl() -> CrawlerRun:
    """One full crawl pass; records and returns a CrawlerRun row."""
    run, _unreachable = run_crawl_with_counts()
    return run


def run_crawl_with_counts() -> tuple[CrawlerRun, int]:
    """One full crawl pass, plus how many names went unanswered upstream.

    The unreachable tally is not a CrawlerRun column — it needs no migration and
    the individual messages are already durable in run.skipped. It is returned
    here so the job summary can distinguish a run that had nothing to do from
    one that could not ask.
    """
    with outbound.managed_session() as session:
        return _run_crawl_with_session(session)


def _run_crawl_with_session(session: requests.Session) -> tuple[CrawlerRun, int]:
    """Run one crawl using a caller-owned session."""
    counts = {"added": 0, "updated": 0, "unreachable": 0}
    errors: list[str] = []
    skipped: list[str] = []
    with db.session_scope() as s:
        targets = [(c.id, c.url, c.user_id) for c in s.execute(select(CrawlerUrl).where(CrawlerUrl.enabled)).scalars()]
    for url_id, url, owner_id in targets:
        error_count = len(errors)
        try:
            data = _fetch_json(session, url)
        except (requests.RequestException, ValueError) as exc:
            errors.append(f"{url}: {exc}")
            status = SYNC_ERROR
            detail: str | None = str(exc)[:2000]
        else:
            _ingest_items(data if isinstance(data, list) else [data], owner_id, url, session, counts, errors, skipped)
            failed = len(errors) != error_count  # skips leave the URL healthy
            status = SYNC_ERROR if failed else SYNC_EVOLVED_REAL
            detail = errors[-1][:2000] if failed else None
        # Each completed URL is durable independently. A removed or replaced
        # registration must not acquire the status of the old target.
        with db.session_scope() as s:
            s.execute(
                update(CrawlerUrl)
                .where(CrawlerUrl.id == url_id, CrawlerUrl.user_id == owner_id, CrawlerUrl.url == url)
                .values(last_checked_at=utcnow(), last_status=status, last_error=detail)
            )
    run = CrawlerRun(
        started_at=utcnow(),
        ended_at=utcnow(),
        urls_count=len(targets),
        added=counts["added"],
        updated=counts["updated"],
        ok=not errors,
        errors=errors,
        skipped=skipped,
        source=SOURCE_LOCAL,
        sync_status=SYNC_EVOLVED_REAL if not errors else SYNC_ERROR,
    )
    with db.session_scope() as s:
        s.add(run)
    return run, counts["unreachable"]


def main() -> int:
    """Jobs-framework entrypoint: configure the DB, crawl, report."""

    def body() -> None:
        run, unreachable = run_crawl_with_counts()
        sys.stdout.write(
            f"crawl: {run.urls_count} urls, +{run.added} added, ~{run.updated} updated, "
            f"{len(run.skipped)} skipped ({unreachable} upstream unreachable), {len(run.errors)} errors\n"
        )

    # Per backend.job_contract: the sweep completed. Unreachable feeds are
    # already durable observations on CrawlerRun and on each URL row, and this
    # job has so few registered URLs that one flaky feed used to exit non-zero
    # for the whole run -- which tripped the breaker for ten days in August.
    return job_runner.run_job("crawler", body)


if __name__ == "__main__":  # pragma: no cover - job entrypoint, exercised via main() in tests
    raise SystemExit(main())

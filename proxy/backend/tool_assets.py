# SPDX-License-Identifier: GPL-3.0-or-later
"""Fetch and serve rebuildable same-origin tool icon cache entries."""

from __future__ import annotations

import hashlib
import tempfile
from contextlib import ExitStack
from datetime import timedelta
from pathlib import Path
from typing import TYPE_CHECKING, Protocol
from urllib.parse import quote, unquote, urlsplit, urlunsplit

import requests
from sqlalchemy import select, update

from backend import config, db, outbound, run_budget
from backend.models import CatalogToolProjection, ToolAssetCache, utcnow

if TYPE_CHECKING:
    from sqlalchemy.orm import Session

ALLOWED_CONTENT_TYPES = {
    "image/gif": ".gif",
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/svg+xml": ".svg",
    "image/webp": ".webp",
}
# Safety cap on icon downloads per run, not the bound that decides a run:
# `DEFAULT_BUDGET` is. 200 was a guess, the job was given 100 of it, and the
# measured cost of a fetch is 0.155s -- so it spent 16 seconds of its hour
# while tens of thousands of tools waited. Set above anything one budgeted run
# can reach, so it only ever catches icons that resolve instantly.
MAX_CANDIDATES = 10_000
# Five minutes of the hour between runs. Icons come from arbitrary third-party
# hosts, so this is deliberately a smaller slice than the sweeps that only talk
# to Wikimedia.
DEFAULT_BUDGET = 300
# Tools settled as "this tool declares no icon" per run. That verdict is decided
# entirely from the projection the scan has already read -- no request is made
# and no file is written -- so it does not belong under the fetch limit and
# never did. Sharing that limit is what put the whole wiki lane behind a
# hundred-an-hour queue sized for downloads: weeks to write rows that cost
# nothing. Bounded anyway, at a size that drains the current backlog in a
# morning, so one run stays a predictable unit of work on a database two dozen
# other jobs share.
MAX_SETTLEMENTS = 5000
# Rows per fetch for the projection scan; see `refresh_candidates`.
STREAM_BATCH_SIZE = 500
# Toolhub's toolinfo schema asks for a Wikimedia Commons file page as a tool's
# icon -- https://commons.wikimedia.org/wiki/File:Adiutor_icon.svg and the like
# -- so the URL a well-formed record declares is a description page, which is
# HTML, and not the image an <img> needs. Every icon this cache has ever failed
# on was one of those, 80 tools' worth, each retried on backoff forever against
# a page whose content type will never change. `Special:FilePath` redirects a
# file title to the file itself, which is the one resolution step between the
# two.
WIKI_PATH_PREFIX = "/wiki/"
WIKI_FILE_PREFIXES = ("file:", "image:")
FILE_PATH_TITLE = "Special:FilePath/"
# A raster icon is often a full screenshot and larger than the fetch budget, so
# the wiki is asked to scale it. Vectors are left whole: a width would rasterize
# them, and an SVG is small enough to take as it is.
THUMBNAIL_WIDTH = 512
VECTOR_SUFFIX = ".svg"
CALLER = outbound.Caller(
    user_agent="toolhub-evolved/0.2 (https://toolhub-evolved.toolforge.org)",
    accept=", ".join(ALLOWED_CONTENT_TYPES),
    scheme_error="icon URL must be public HTTPS",
)


def cache_dir() -> Path:
    default = str(Path(tempfile.gettempdir()) / "toolhub-evolved-assets")
    value = config.toolhub_asset_cache_dir(default)
    return Path(value).expanduser().resolve()


def _clean_name(value: object) -> str:
    return str(value or "").strip()[:255]


def _wiki_file_url(url: str) -> str:
    """Resolve a wiki file-description page to a URL for the file itself.

    Anything that is not such a page is returned untouched, and the rewrite
    stays on the host the record named, so this widens no reach: it only stops
    asking a wiki for an article when what is wanted is an image.
    """
    parts = urlsplit(url)
    if not parts.path.startswith(WIKI_PATH_PREFIX):
        return url
    title = unquote(parts.path[len(WIKI_PATH_PREFIX) :])
    prefix = next((item for item in WIKI_FILE_PREFIXES if title[: len(item)].casefold() == item), "")
    name = title[len(prefix) :].strip() if prefix else ""
    if not name:
        return url
    query = "" if name.casefold().endswith(VECTOR_SUFFIX) else f"width={THUMBNAIL_WIDTH}"
    path = f"{WIKI_PATH_PREFIX}{FILE_PATH_TITLE}{quote(name, safe='')}"
    return urlunsplit((parts.scheme, parts.netloc, path, query, ""))


def _scaled_wiki_file_url(url: str) -> str:
    """Ask a wiki to scale a file it is already being asked for, or say it cannot."""
    parts = urlsplit(url)
    if parts.query or not parts.path.startswith(f"{WIKI_PATH_PREFIX}{FILE_PATH_TITLE}"):
        return url
    return urlunsplit((parts.scheme, parts.netloc, parts.path, f"width={THUMBNAIL_WIDTH}", ""))


def _fetch_icon(session: requests.Session, url: str) -> tuple[outbound.BoundedResponse, str]:
    """Fetch one icon, retrying once for a scaled copy the wiki can render.

    Vectors are asked for whole because a width would rasterize them, but a
    handful of them are drawings large enough to exceed the fetch budget. For
    those the wiki can produce a bounded raster of the same file, which is a
    better answer than a tool that never gets an icon at all.
    """
    try:
        response = outbound.fetch_bounded_response(session, url, policy=outbound.PUBLIC_IMAGE, caller=CALLER)
        return response, _content_suffix(response.content_type)
    except ValueError:
        scaled = _scaled_wiki_file_url(url)
        if scaled == url:
            raise
    response = outbound.fetch_bounded_response(session, scaled, policy=outbound.PUBLIC_IMAGE, caller=CALLER)
    return response, _content_suffix(response.content_type)


class _IconProjection(Protocol):
    @property
    def effective_record(self) -> object: ...

    @property
    def provenance(self) -> object: ...


def _icon_source(row: _IconProjection) -> tuple[str, str]:
    """Resolve a projection's declared icon URL and which source supplied it.

    The protocol covers both callers because `refresh_candidates` hands this a `Row` of just
    `effective_record` and `provenance` rather than the whole entity; both
    expose the two attributes this reads by the same names.
    """
    record = row.effective_record if isinstance(row.effective_record, dict) else {}
    url = str(record.get("icon") or "").strip()
    evidence = row.provenance.get("icon", []) if isinstance(row.provenance, dict) else []
    source = next((str(item.get("source") or "") for item in evidence if item.get("effective")), "")
    return _wiki_file_url(url), source or "official_toolhub"


def _store_file(body: bytes, suffix: str) -> tuple[str, str]:
    digest = hashlib.sha256(body).hexdigest()
    target_dir = cache_dir()
    target_dir.mkdir(mode=0o750, parents=True, exist_ok=True)
    target = target_dir / f"{digest}{suffix}"
    if not target.exists():
        # No writer may reopen another writer's temporary inode once that
        # inode has been renamed into the public, content-addressed cache.
        with ExitStack() as cleanup:
            with tempfile.NamedTemporaryFile(
                dir=target_dir, prefix=f".{digest}.", suffix=".tmp", delete=False
            ) as stream:
                temporary = Path(stream.name)
                cleanup.callback(temporary.unlink, missing_ok=True)
                stream.write(body)
            temporary.replace(target)
    return digest, str(target)


def _content_suffix(content_type: str) -> str:
    suffix = ALLOWED_CONTENT_TYPES.get(content_type)
    if suffix is None:
        message = f"unsupported icon content type: {content_type or 'missing'}"
        raise ValueError(message)
    return suffix


def _locked_sources(s: Session, names: list[str]) -> dict[str, tuple[str, str]]:
    """Lock projections first, including those with no asset row yet."""
    projection = CatalogToolProjection
    selected = projection.tool_name.in_(names)
    if s.get_bind().dialect.name == "sqlite":
        # SQLite ignores FOR UPDATE, so acquire the write reservation first.
        s.execute(update(projection).where(selected).values(tool_name=projection.tool_name))
    rows = s.execute(
        select(projection.tool_name, projection.effective_record, projection.provenance)
        .where(selected)
        .order_by(projection.tool_name)
        .with_for_update()
    )
    return {row.tool_name: _icon_source(row) for row in rows}


def _current_asset(s: Session, name: str, url: str, source: str) -> ToolAssetCache | None:
    if _locked_sources(s, [name]).get(name) != (url, source):
        return None
    row = s.get(ToolAssetCache, name, with_for_update=True) or ToolAssetCache(tool_name=name)
    s.add(row)
    row.source_url = url
    row.source_type = source
    row.checked_at = utcnow()
    return row


def _record_asset_error(name: str, url: str, source: str, message: str) -> dict[str, object]:
    with db.session_scope() as s:
        row = _current_asset(s, name, url, source)
        if row is None:
            return {"toolName": name, "status": "skipped"}
        return _asset_failure(row, message)


def _asset_failure(row: ToolAssetCache, message: str) -> dict[str, object]:
    row.status = "error"
    row.attempts = (row.attempts or 0) + 1
    row.next_attempt_at = utcnow() + timedelta(hours=min(24, 2 ** min(row.attempts, 4)))
    row.last_error = message
    return {"toolName": row.tool_name, "status": "error", "error": message}


def refresh_tool(tool_name: str, *, session: requests.Session | None = None) -> dict[str, object]:
    name = _clean_name(tool_name)
    if not name:
        return {"toolName": "", "status": "skipped"}
    with db.session_scope() as s:
        projection = s.get(CatalogToolProjection, name)
        if projection is None:
            return {"toolName": name, "status": "missing_projection"}
        url, source = _icon_source(projection)
    if not url:
        settled = _settle_missing([(name, source)])
        return {"toolName": name, "status": "missing" if settled else "skipped"}
    try:
        with outbound.managed_session(session) as http:
            response, suffix = _fetch_icon(http, url)
    except (requests.RequestException, OSError, ValueError) as exc:
        return _record_asset_error(name, url, source, str(exc)[:1000])
    return _publish_icon(name, url, source, response, suffix)


def _publish_icon(
    name: str, url: str, source: str, response: outbound.BoundedResponse, suffix: str
) -> dict[str, object]:
    with db.session_scope() as s:
        row = _current_asset(s, name, url, source)
        if row is None:
            return {"toolName": name, "status": "skipped"}
        # Fetch outside the transaction. Only publish the bounded icon after
        # confirming the source is still current under the projection lock.
        try:
            digest, path = _store_file(response.body, suffix)
        except (OSError, ValueError) as exc:
            return _asset_failure(row, str(exc)[:1000])
        row.content_type = response.content_type
        row.size_bytes = len(response.body)
        row.sha256 = digest
        row.cached_path = path
        row.etag = response.etag
        row.last_modified = response.last_modified
        row.status = "ready"
        row.next_attempt_at = None
        row.attempts = 0
        row.last_error = None
    return {"toolName": name, "status": "ready", "bytes": len(response.body), "sha256": digest}


def _settle_missing(settlements: list[tuple[str, str]]) -> int:
    """Record "this tool declares no icon" for tools that need no request to decide.

    The candidate scan is a snapshot. Recheck one bounded chunk at a time
    under lock so an icon added during the scan cannot be marked missing.
    """
    written = 0
    for start in range(0, len(settlements), STREAM_BATCH_SIZE):
        chunk = settlements[start : start + STREAM_BATCH_SIZE]
        with db.session_scope() as s:
            names = [name for name, _source in chunk]
            sources = _locked_sources(s, names)
            assets = s.scalars(
                select(ToolAssetCache)
                .where(ToolAssetCache.tool_name.in_(names))
                .order_by(ToolAssetCache.tool_name)
                .with_for_update()
            )
            existing = {asset.tool_name: asset for asset in assets}
            for name, source in chunk:
                if sources.get(name) != ("", source):
                    continue
                row = existing.get(name) or ToolAssetCache(tool_name=name)
                s.add(row)
                row.source_url = ""
                row.source_type = source
                row.status = "missing"
                row.checked_at = utcnow()
                row.next_attempt_at = None
                row.last_error = None
                written += 1
    return written


def refresh_candidates(limit: int = MAX_CANDIDATES, *, budget: run_budget.Budget | None = None) -> dict[str, float]:
    """Refresh what needs a request, and settle what does not, under separate bounds.

    `ready` counts icons actually fetched. It used to count `missing` too --
    `result["status"] in {"ready", "missing"}` -- which reported "ready: 100"
    every hour for a queue that was downloading nothing at all, and hid the
    fact that the limit was being spent on rows rather than requests.

    The fetch loop stops when `budget` is spent. Settlements are not under it:
    they are decided from columns already in memory and cost no request, so a
    deadline sized for downloads would be the wrong bound for them -- which is
    the same mistake as sharing the fetch limit, made in the other direction.
    """
    bounded = max(1, min(MAX_CANDIDATES, int(limit or 1)))
    clock = budget or run_budget.Budget(DEFAULT_BUDGET)
    candidates: list[str] = []
    settlements: list[tuple[str, str]] = []
    candidate_count = settlement_count = 0
    with db.session_scope() as s:
        # Columns, not entities, and the projection scan streams. This loop
        # keeps only tool names, but selecting `CatalogToolProjection` loaded
        # two JSON blobs rather than the entity's four JSON blobs plus
        # `search_text` per row -- ~10KB each -- and
        # `ToolAssetCache` whole on top of it. Once discovery opened up to
        # every Wikimedia project the projection table outgrew the job's
        # memory, and every hourly tick was OOM-killed for a day. `yield_per`
        # keeps peak memory at one batch of projections however far the
        # catalogue grows. The outer join supplies the asset columns in the
        # same streamed result, so an all-assets dictionary cannot grow with
        # the catalogue either.
        projections = s.execute(
            select(
                CatalogToolProjection.tool_name,
                CatalogToolProjection.effective_record,
                CatalogToolProjection.provenance,
                ToolAssetCache.source_url.label("asset_source_url"),
                ToolAssetCache.status.label("asset_status"),
                ToolAssetCache.next_attempt_at.label("asset_next_attempt_at"),
            )
            .outerjoin(ToolAssetCache, ToolAssetCache.tool_name == CatalogToolProjection.tool_name)
            .order_by(CatalogToolProjection.tool_name)
            .execution_options(yield_per=STREAM_BATCH_SIZE)
        )
        for projection in projections:
            url, source = _icon_source(projection)
            asset_source_url = projection.asset_source_url
            asset_status = projection.asset_status
            asset_next_attempt_at = projection.asset_next_attempt_at
            has_asset = asset_source_url is not None or asset_status is not None or asset_next_attempt_at is not None
            retry_ready = has_asset and (asset_next_attempt_at is None or asset_next_attempt_at <= utcnow())
            if not (
                not has_asset
                or asset_source_url != url
                or asset_status == "pending"
                or (asset_status == "error" and retry_ready)
            ):
                continue
            # Which list decides whether this tool costs a request. Neither the
            # user-script nor the gadget lane publishes an `icon`, so almost
            # every wiki tool lands in `settlements` and is finished without
            # touching the network.
            if url:
                candidate_count += 1
                if len(candidates) < bounded:
                    candidates.append(projection.tool_name)
            else:
                settlement_count += 1
                if len(settlements) < MAX_SETTLEMENTS:
                    settlements.append((projection.tool_name, source))
    missing = _settle_missing(settlements)
    ready = errors = processed = 0
    with outbound.managed_session() as http:
        for name in candidates:
            if not clock.remains():
                break
            processed += 1
            result = refresh_tool(name, session=http)
            ready += result["status"] == "ready"
            errors += result["status"] == "error"
    return {
        "candidates": candidate_count + settlement_count,
        "fetches": candidate_count,
        "processed": processed,
        "ready": ready,
        "errors": errors,
        "settled": missing,
        "settlements": settlement_count,
        "spentSeconds": round(clock.spent(), 1),
        "budgeted": int(clock.seconds),
    }


def cached_asset(tool_name: str) -> tuple[bytes, str, str] | None:
    name = _clean_name(tool_name)
    with db.session_scope() as s:
        row = s.execute(
            select(
                ToolAssetCache.status, ToolAssetCache.cached_path, ToolAssetCache.content_type, ToolAssetCache.sha256
            ).where(ToolAssetCache.tool_name == name)
        ).one_or_none()
    if row is None or row.status != "ready" or not row.cached_path:
        return None
    root = cache_dir()
    path = Path(row.cached_path).resolve()
    if path.parent != root or not path.is_file():
        return None
    return path.read_bytes(), row.content_type, row.sha256

# SPDX-License-Identifier: GPL-3.0-or-later
"""Automated discovery of toolinfo.json locations for official Toolhub tools."""

import json
from collections.abc import Mapping
from datetime import datetime, timedelta
from typing import NotRequired, TypedDict
from urllib.parse import quote, urljoin, urlparse, urlunparse

import requests
from defusedxml import ElementTree
from sqlalchemy import select, update
from sqlalchemy.dialects.mysql import insert as mysql_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import InstrumentedAttribute, Session

from backend import db, graph_enrichment, json_boundary, outbound, toolhub
from backend.author_claims import dedupe_strings
from backend.models import ToolAuthorClaim, ToolinfoDiscovery, ToolinfoDiscoveryMeta, utcnow
from backend.sync import SOURCE_LOCAL, SYNC_EVOLVED_REAL, clean_error

UA = "toolhub-evolved-toolinfo-discovery/1.0 (https://toolhub-evolved.toolforge.org; christophe@aeptus.com)"
MAX_URL = 2000
MAX_ITEMS_PER_TOOLINFO = 200
MAX_SITEMAP_LOCS = 200
_JSON_CALLER = outbound.Caller(UA, "application/json", "only public https URLs are discovered")
_XML_CALLER = outbound.Caller(UA, "application/xml,text/xml", "only public https URLs are discovered")
HTTP_NOT_FOUND = 404
STATUS_PENDING = "pending"
STATUS_FOUND = "found"
STATUS_NOT_FOUND = "not_found"
STATUS_ERROR = "error"
STATUS_NO_URL = "no_url"
FOUND_TTL = timedelta(days=7)
NOT_FOUND_TTL = timedelta(days=1)
ERROR_TTL = timedelta(hours=1)
TOOLHUB_LIST_PAGE_SIZE = 100
TOOLHUB_LIST_CURSOR_KEY = "toolhub_tools_page"


def _fetch_body(session: requests.Session, url: str, *, accept: str) -> bytes:
    """Fetch a discovered document under the strict public-fetch policy.

    Discovery walks URLs derived from tool metadata, so the target is not ours to
    trust: https only, non-public addresses refused, redirects refused, body
    capped. See backend.outbound for why each of those is there.
    """
    caller = _XML_CALLER if "xml" in accept else _JSON_CALLER
    return outbound.fetch_bounded(session, url, policy=outbound.STRICT_PUBLIC, caller=caller)


def fetch_toolinfo_json_once(url: str, session: requests.Session | None = None) -> object:
    """Fetch one candidate toolinfo.json document."""
    with outbound.managed_session(session) as active_session:
        return json_boundary.decode(_fetch_body(active_session, url, accept="application/json").decode("utf-8"))


def _optional_text(value: object) -> str | None:
    return value if isinstance(value, str) and value else None


def _strings(value: object) -> list[str]:
    if not isinstance(value, list):
        return []
    return [str(item) for item in value if isinstance(item, (str, int)) and not isinstance(item, bool)]


def normalize_record(item: dict[str, object]) -> dict[str, object] | None:
    """Map a toolinfo item to the SPA's compact record shape (None when invalid).

    Lives here rather than in ``crawl.py`` so the backend package does not have
    to import a Toolforge job script to use it. ``crawl.py`` already imports the
    backend package, so this keeps every dependency pointing one way; see
    ``v1_write._fetch_toolinfo_json_once``, which used to reach into the crawler.
    """
    if not all(isinstance(item.get(f), str) and item[f] for f in ("name", "title", "description", "url")):
        return None
    keywords = item.get("keywords", [])
    if isinstance(keywords, str):
        keywords = [k.strip() for k in keywords.split(",") if k.strip()]
    return {
        "title": item["title"],
        "description": item["description"],
        "url": item["url"],
        "repository": _optional_text(item.get("repository")),
        "license": _optional_text(item.get("license")),
        "toolType": _optional_text(item.get("tool_type")),
        "keywords": _strings(keywords),
        "forWikis": _strings(item.get("for_wikis")),
        "uiLanguages": _strings(item.get("available_ui_languages")),
        "deprecated": item.get("deprecated") is True,
        "experimental": item.get("experimental") is True,
        "origin": "crawler",
    }


def fetch_sitemap_xml_once(url: str, session: requests.Session | None = None) -> str:
    """Fetch one candidate sitemap XML document."""
    with outbound.managed_session(session) as active_session:
        return _fetch_body(active_session, url, accept="application/xml,text/xml").decode("utf-8")


def _exception_status(exc: BaseException) -> int | None:
    """Extract an HTTP status code from requests exceptions when available."""
    response = getattr(exc, "response", None)
    status_code = getattr(response, "status_code", None)
    return status_code if isinstance(status_code, int) else None


def _https_upgraded(raw_url: str) -> str:
    """Return `raw_url` with http upgraded to https on Wikimedia Cloud hosts.

    Toolhub records some Cloud tools with http:// URLs, but those hosts serve
    https — the plain-http entry is stale metadata, not a real endpoint. Building
    the candidate as https fixes those without teaching the fetch policy to accept
    http, which would weaken the DNS-rebinding guarantee for every user-registered
    URL in order to fix a URL-construction problem.
    """
    parsed = urlparse(raw_url)
    if parsed.scheme.lower() != "http" or not outbound.is_split_horizon_public_host((parsed.hostname or "").lower()):
        return raw_url
    return urlunparse(parsed._replace(scheme="https"))


def _origin(raw_url: str) -> str:
    parsed = urlparse(_https_upgraded(raw_url))
    return f"{parsed.scheme.lower()}://{parsed.netloc}"


def _root_toolinfo_url(raw_url: str) -> str:
    url = _https_upgraded(raw_url)
    parsed = urlparse(url)
    return url if parsed.path.rstrip("/").endswith("toolinfo.json") else f"{_origin(url)}/toolinfo.json"


def _sitemap_url(raw_url: str) -> str:
    return f"{_origin(raw_url)}/sitemap.xml"


def _toolinfo_items(data: object) -> list[dict[str, object]]:
    if isinstance(data, dict):
        return [data]
    if isinstance(data, list):
        return [item for item in data[:MAX_ITEMS_PER_TOOLINFO] if isinstance(item, dict)]
    return []


def matching_toolinfo_item(data: object, tool_name: str, *, case_sensitive: bool = True) -> dict[str, object] | None:
    """Match complete names; only non-authoritative discovery may case-fold."""
    target = tool_name if case_sensitive else tool_name.casefold()
    for item in _toolinfo_items(data):
        name = item.get("name")
        if isinstance(name, str) and (name.strip() if case_sensitive else name.strip().casefold()) == target:
            return item
    return None


def _toolinfo_names(data: object) -> list[str]:
    """Return compact tool names found in a toolinfo object or array."""
    return dedupe_strings([item.get("name") for item in _toolinfo_items(data)])


def _sitemap_toolinfo_urls(xml_text: str, *, sitemap_url: str, origin: str) -> list[str]:
    """Return same-origin toolinfo.json URLs advertised by a sitemap."""
    try:
        root = ElementTree.fromstring(xml_text)
    except ElementTree.ParseError:
        return []
    origin_parsed = urlparse(origin)
    urls: list[str] = []
    for node in root.iter():
        if node.tag.rsplit("}", 1)[-1] != "loc" or not node.text:
            continue
        candidate = urljoin(sitemap_url, node.text.strip())
        parsed = urlparse(candidate)
        if parsed.scheme != "https" or parsed.netloc != origin_parsed.netloc:
            continue
        if not parsed.path.rstrip("/").endswith("toolinfo.json"):
            continue
        if len(candidate) > MAX_URL:
            continue
        urls.append(candidate)
        if len(urls) >= MAX_SITEMAP_LOCS:
            break
    return dedupe_strings(urls)


class _Attempt(TypedDict):
    url: str
    method: str
    ok: bool
    status: NotRequired[int | None]
    error: NotRequired[str | None]


def _discovery_attempt(
    url: str,
    method: str,
    attempts: list[_Attempt],
    session: requests.Session,
) -> tuple[object | None, bool]:
    """Try one candidate URL, recording a normalized discovery attempt."""
    try:
        data = fetch_toolinfo_json_once(url, session)
    except (requests.RequestException, ValueError, json.JSONDecodeError) as exc:
        status = _exception_status(exc)
        attempts.append({"url": url, "method": method, "ok": False, "status": status, "error": clean_error(str(exc))})
        return None, status == HTTP_NOT_FOUND
    attempts.append({"url": url, "method": method, "ok": True})
    return data, False


def discover_toolinfo_url(
    raw_url: str,
    session: requests.Session | None = None,
    *,
    tool_name: str = "",
) -> dict[str, object]:
    """Discover a concrete toolinfo.json URL by checking root first, then sitemap after root 404."""
    url = raw_url.strip()
    with outbound.managed_session(session) as active_session:
        root_url = _root_toolinfo_url(url)
        attempts: list[_Attempt] = []
        data, root_not_found = _discovery_attempt(root_url, "root", attempts, active_session)
        if data is not None:
            return _found_payload(url, root_url, "root", data, attempts, tool_name=tool_name)
        if not root_not_found:
            return {
                "ok": False,
                "status": STATUS_ERROR,
                "inputUrl": url,
                "attempts": attempts,
                "lastError": attempts[-1].get("error") or "toolinfo.json could not be fetched",
            }

        sitemap_url = _sitemap_url(url)
        try:
            sitemap_xml = fetch_sitemap_xml_once(sitemap_url, active_session)
            attempts.append({"url": sitemap_url, "method": "sitemap", "ok": True})
        except (requests.RequestException, ValueError) as exc:
            attempts.append(
                {
                    "url": sitemap_url,
                    "method": "sitemap",
                    "ok": False,
                    "status": _exception_status(exc),
                    "error": clean_error(str(exc)),
                }
            )
            return {
                "ok": False,
                "status": STATUS_NOT_FOUND,
                "inputUrl": url,
                "attempts": attempts,
                "lastError": "toolinfo.json not found at root and sitemap.xml could not be used",
            }

        for candidate in _sitemap_toolinfo_urls(sitemap_xml, sitemap_url=sitemap_url, origin=_origin(url)):
            data, _not_found = _discovery_attempt(candidate, "sitemap-toolinfo", attempts, active_session)
            if data is not None:
                return _found_payload(url, candidate, "sitemap", data, attempts, tool_name=tool_name)
        return {
            "ok": False,
            "status": STATUS_NOT_FOUND,
            "inputUrl": url,
            "attempts": attempts,
            "lastError": "toolinfo.json not found at root or in sitemap.xml",
        }


def _matching_record(data: object, tool_name: str) -> dict[str, object] | None:
    if not tool_name:
        return None
    matching = matching_toolinfo_item(data, tool_name, case_sensitive=False)
    if matching is None:
        return None
    fields = ("name", *graph_enrichment.FACET_FIELDS)
    return {field: matching[field] for field in fields if field in matching}


def _found_payload(  # noqa: PLR0913 - URL, method, document, attempts, and target are distinct evidence
    input_url: str,
    toolinfo_url: str,
    method: str,
    data: object,
    attempts: list[_Attempt],
    *,
    tool_name: str = "",
) -> dict[str, object]:
    payload = {
        "ok": True,
        "status": STATUS_FOUND,
        "method": method,
        "inputUrl": input_url,
        "toolinfoUrl": toolinfo_url,
        "toolNames": _toolinfo_names(data),
        "attempts": attempts,
    }
    matched = _matching_record(data, tool_name)
    if matched is not None:
        payload["toolRecord"] = matched
    return payload


def tool_discovery_candidate_url(tool: Mapping[str, object]) -> str:
    """Return the best URL to probe for one official Toolhub tool."""
    for key in ("toolinfo_url", "toolinfoUrl"):
        value = tool.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    value = tool.get("url")
    return value.strip() if isinstance(value, str) else ""


def discovery_payload(row: ToolinfoDiscovery | None) -> dict[str, object]:
    """Serialize one stored discovery row for owner-facing APIs."""
    if row is None:
        return {"status": STATUS_PENDING, "source": SOURCE_LOCAL, "syncStatus": SYNC_EVOLVED_REAL}
    return {
        "toolName": row.tool_name,
        "toolUrl": row.tool_url,
        "status": row.status or STATUS_PENDING,
        "method": row.method or "",
        "toolinfoUrl": row.toolinfo_url or "",
        "toolNames": row.tool_names if isinstance(row.tool_names, list) else [],
        "attempts": row.attempts if isinstance(row.attempts, list) else [],
        "checkedAt": _iso(row.checked_at),
        "expiresAt": _iso(row.expires_at),
        "lastError": row.last_error or "",
        "source": row.source or SOURCE_LOCAL,
        "syncStatus": row.sync_status or SYNC_EVOLVED_REAL,
    }


def _iso(value: datetime | None) -> str:
    return value.isoformat() + "Z" if value is not None else ""


def _expiry_for_status(status: str) -> datetime:
    now = utcnow()
    if status == STATUS_FOUND:
        return now + FOUND_TTL
    if status == STATUS_NOT_FOUND:
        return now + NOT_FOUND_TTL
    if status == STATUS_ERROR:
        return now + ERROR_TTL
    if status == STATUS_NO_URL:
        return now + NOT_FOUND_TTL
    return now


def _insert_missing(s: Session, key: InstrumentedAttribute[str], values: dict[str, str]) -> None:
    """Let the unique index serialize concurrent creators without replacing existing data."""
    if s.get_bind().dialect.name == "sqlite":
        statement = sqlite_insert(key.class_).values(**values)
        s.execute(statement.on_conflict_do_nothing(index_elements=[key]))
    else:
        insert = mysql_insert(key.class_).values(**values)
        s.execute(insert.on_duplicate_key_update(**{key.key: key}))


def _locked_candidate(s: Session, tool_name: str) -> ToolinfoDiscovery:
    _insert_missing(s, ToolinfoDiscovery.tool_name, {"tool_name": tool_name})
    return s.execute(
        select(ToolinfoDiscovery)
        .where(ToolinfoDiscovery.tool_name == tool_name)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one()


def _lock_if_current(s: Session, queued: ToolinfoDiscovery) -> ToolinfoDiscovery | None:
    """Compare and lock in one write, including on SQLite where FOR UPDATE is ignored."""
    matched = s.connection().execute(
        update(ToolinfoDiscovery)
        .where(
            ToolinfoDiscovery.id == queued.id,
            ToolinfoDiscovery.tool_name == queued.tool_name,
            ToolinfoDiscovery.tool_url == queued.tool_url,
            ToolinfoDiscovery.status == queued.status,
            ToolinfoDiscovery.checked_at == queued.checked_at,
            ToolinfoDiscovery.expires_at == queued.expires_at,
        )
        .values(id=ToolinfoDiscovery.id)
    )
    if matched.rowcount != 1:
        return None
    row = s.execute(select(ToolinfoDiscovery).where(ToolinfoDiscovery.id == queued.id).with_for_update()).scalar_one()
    # MariaDB may compare URL paths case-insensitively under its default collation.
    return row if row.tool_url == queued.tool_url else None


def _pending(row: ToolinfoDiscovery, tool_url: str) -> ToolinfoDiscovery:
    if tool_url and row.tool_url != tool_url[:MAX_URL]:
        row.expires_at = utcnow() if row.tool_url or row.status != STATUS_PENDING else None
        row.tool_url = tool_url[:MAX_URL]
        row.status = STATUS_PENDING
        row.payload = None
        row.method = row.toolinfo_url = row.checked_at = row.last_error = None
        row.tool_names = []
        row.attempts = []
    return row


def upsert_pending(s: Session, *, tool_name: str, tool_url: str) -> ToolinfoDiscovery:
    """Ensure one discovered owner tool has a row ready for the background job."""
    return _pending(_locked_candidate(s, tool_name), tool_url)


def _no_url(row: ToolinfoDiscovery, last_error: str) -> ToolinfoDiscovery:
    row.tool_url = ""
    return _apply_result(row, {"status": STATUS_NO_URL, "lastError": last_error})


def upsert_no_url(s: Session, *, tool_name: str, last_error: str) -> ToolinfoDiscovery:
    """Record that Toolhub has no usable URL from which Evolved can discover toolinfo.json."""
    return _no_url(_locked_candidate(s, tool_name), last_error)


def upsert_result(s: Session, *, tool_name: str, tool_url: str, result: dict[str, object]) -> ToolinfoDiscovery:
    """Persist a result only for the current candidate URL."""
    row = _locked_candidate(s, tool_name)
    if not row.tool_url and row.status == STATUS_PENDING:
        row.tool_url = tool_url[:MAX_URL]
    if row.tool_url != tool_url[:MAX_URL]:
        return row
    return _apply_result(row, result)


def _publish_result(s: Session, queued: ToolinfoDiscovery, result: dict[str, object]) -> bool:
    row = _lock_if_current(s, queued)
    if row is None:
        return False
    _apply_result(row, result)
    return True


def _apply_result(row: ToolinfoDiscovery, result: dict[str, object]) -> ToolinfoDiscovery:
    status = str(result.get("status") or (STATUS_FOUND if result.get("ok") else STATUS_ERROR))
    row.status = status
    row.method = str(result.get("method") or "") or None
    row.toolinfo_url = str(result.get("toolinfoUrl") or "")[:MAX_URL] or None
    tool_names = result.get("toolNames")
    row.tool_names = tool_names if isinstance(tool_names, list) else []
    payload = result.get("toolRecord")
    row.payload = payload if isinstance(payload, dict) else None
    attempts = result.get("attempts")
    row.attempts = attempts if isinstance(attempts, list) else []
    row.checked_at = utcnow()
    row.expires_at = _expiry_for_status(status)
    row.last_error = clean_error(str(result.get("lastError") or "")) or None
    row.source = SOURCE_LOCAL
    row.sync_status = SYNC_EVOLVED_REAL
    return row


def ensure_pending_for_candidates(candidates: Mapping[str, Mapping[str, object]]) -> dict[str, dict[str, object]]:
    """Create pending discovery rows for resolver candidates and return stored payloads."""
    tool_names = list(candidates)
    with db.session_scope() as s:
        for tool_name in sorted(tool_names):  # Consistent lock order across overlapping batches.
            tool = candidates[tool_name].get("tool")
            tool_url = tool_discovery_candidate_url(tool if isinstance(tool, dict) else {})
            if tool_url:
                upsert_pending(s, tool_name=tool_name, tool_url=tool_url)
            else:
                upsert_no_url(s, tool_name=tool_name, last_error="official Toolhub record has no URL to probe")
        rows = {
            row.tool_name: discovery_payload(row)
            for row in s.execute(select(ToolinfoDiscovery).where(ToolinfoDiscovery.tool_name.in_(tool_names))).scalars()
        }
    return {name: rows.get(name, discovery_payload(None)) for name in tool_names}


def _toolhub_detail_for_name(tool_name: str) -> dict[str, object]:
    payload = toolhub.public_api_get(f"/api/tools/{quote(tool_name, safe='')}/")
    if not isinstance(payload, dict):
        message = "official Toolhub detail must be an object"
        raise TypeError(message)
    return payload


def _claim_tool_names(limit: int) -> list[str]:
    with db.session_scope() as s:
        return [
            name
            for name in s.execute(select(ToolAuthorClaim.tool_name).group_by(ToolAuthorClaim.tool_name).limit(limit))
            .scalars()
            .all()
            if name
        ]


def _clean_tool_name(value: object) -> str:
    return value.strip() if isinstance(value, str) and value.strip() else ""


def _toolhub_tool_listing_page(
    page: int, *, page_size: int = TOOLHUB_LIST_PAGE_SIZE
) -> tuple[list[dict[str, object]], bool]:
    """Fetch one page from official Toolhub's canonical tool list."""
    payload = toolhub.public_api_get("/api/tools/", params={"page": page, "page_size": page_size})
    if isinstance(payload, list):
        return [row for row in payload if isinstance(row, dict)], False
    if not isinstance(payload, dict):
        return [], False
    results = payload.get("results")
    rows = [row for row in results if isinstance(row, dict)] if isinstance(results, list) else []
    has_next = bool(payload.get("next"))
    return rows, has_next


def _meta_int(s: Session, key: str, default: int) -> int:
    row = s.get(ToolinfoDiscoveryMeta, key)
    if row is None:
        return default
    try:
        return max(1, int(row.value))
    except ValueError:
        return default


def _set_meta_int(s: Session, key: str, value: int, *, expected: int) -> None:
    _insert_missing(s, ToolinfoDiscoveryMeta.key, {"key": key, "value": "1"})
    row = s.get_one(ToolinfoDiscoveryMeta, key, with_for_update=True)
    if _meta_int(s, key, 1) == expected:
        row.value = str(max(1, value))
        row.updated_at = utcnow()


def _read_candidate(tool_name: str) -> ToolinfoDiscovery | None:
    with db.session_scope() as s:
        return s.scalar(select(ToolinfoDiscovery).where(ToolinfoDiscovery.tool_name == tool_name))


def _seed_candidate(
    s: Session, tool_name: str, tool_url: str, previous: ToolinfoDiscovery | None
) -> ToolinfoDiscovery | None:
    if previous is None:
        row = _locked_candidate(s, tool_name)
        if row.tool_url or row.status != STATUS_PENDING:
            return None
    else:
        current = _lock_if_current(s, previous)
        if current is None:
            return None
        row = current
    if not tool_url:
        return _no_url(row, "official Toolhub record has no URL to probe")
    return _pending(row, tool_url)


def _tool_url_from_listing_row(row: Mapping[str, object]) -> str:
    tool_url = tool_discovery_candidate_url(row)
    if tool_url:
        return tool_url
    tool_name = _clean_tool_name(row.get("name"))
    detail = _toolhub_detail_for_name(tool_name) if tool_name else {}
    return tool_discovery_candidate_url(detail)


def _seed_listing_row(row: Mapping[str, object]) -> dict[str, int]:
    """Create or update discovery state from one official Toolhub listing row."""
    tool_name = _clean_tool_name(row.get("name"))
    if not tool_name:
        return {"seeded": 0, "skipped": 1, "errors": 0}
    before = _read_candidate(tool_name)
    try:
        tool_url = _tool_url_from_listing_row(row)
    except (toolhub.ToolhubAPIError, requests.RequestException, TypeError):
        return {"seeded": 0, "skipped": 1, "errors": 1}
    with db.session_scope() as s:
        if _seed_candidate(s, tool_name, tool_url, before) is None or not tool_url:
            return {"seeded": 0, "skipped": 1, "errors": 0}
    return {"seeded": int(before is None or before.tool_url != tool_url[:MAX_URL]), "skipped": 0, "errors": 0}


def seed_from_toolhub_listing(
    limit: int = 100,
    *,
    page_size: int = TOOLHUB_LIST_PAGE_SIZE,
    max_pages: int = 1,
) -> dict[str, int]:
    """Seed discovery rows by walking official Toolhub tool-list pages over repeated job runs."""
    if limit <= 0 or max_pages <= 0:
        return {"seeded": 0, "skipped": 0, "errors": 0}
    effective_page_size = max(1, min(page_size, limit))
    with db.session_scope() as s:
        page = _meta_int(s, TOOLHUB_LIST_CURSOR_KEY, 1)

    seeded = skipped = errors = 0
    next_page = page
    pages_scanned = 0
    while seeded < limit and pages_scanned < max_pages:
        try:
            rows, has_next = _toolhub_tool_listing_page(next_page, page_size=effective_page_size)
        except (toolhub.ToolhubAPIError, requests.RequestException):
            errors += 1
            break
        pages_scanned += 1
        if not rows:
            next_page = 1
            break
        for row in rows:
            row_summary = _seed_listing_row(row)
            seeded += row_summary["seeded"]
            skipped += row_summary["skipped"]
            errors += row_summary["errors"]
            if seeded >= limit:
                break
        if not has_next:
            next_page = 1
            break
        next_page += 1

    with db.session_scope() as s:
        _set_meta_int(s, TOOLHUB_LIST_CURSOR_KEY, next_page, expected=page)
    return {"seeded": seeded, "skipped": skipped, "errors": errors}


def _seed_claims(rows: list[ToolinfoDiscovery], limit: int, now: datetime) -> tuple[int, int, int]:
    seeded = skipped = errors = 0
    queued_names = {row.tool_name for row in rows}

    for tool_name in _claim_tool_names(limit):
        if len(rows) >= limit:
            break
        if tool_name in queued_names:
            continue
        existing = _read_candidate(tool_name)
        if existing is not None and existing.expires_at is not None and existing.expires_at > now:
            continue
        try:
            detail = _toolhub_detail_for_name(tool_name)
        except (toolhub.ToolhubAPIError, requests.RequestException, TypeError):
            skipped += 1
            errors += 1
            continue
        tool_url = tool_discovery_candidate_url(detail)
        if not tool_url:
            skipped += 1
            continue
        with db.session_scope() as s:
            candidate = _seed_candidate(s, tool_name, tool_url, existing)
            if candidate is None:
                skipped += 1
                continue
            s.flush()
            s.refresh(candidate)  # Match the database's timestamp precision when publishing.
            rows.append(candidate)
        seeded += 1
    return seeded, skipped, errors


def refresh_known_discoveries(limit: int = 100) -> dict[str, int]:
    """Refresh stale/missing discovery rows and seed rows from known author claims."""
    refreshed = found = missing = 0
    listing_summary = seed_from_toolhub_listing(limit=limit)
    now = utcnow()
    with db.session_scope() as s:
        rows = list(
            s.execute(
                select(ToolinfoDiscovery)
                .where(ToolinfoDiscovery.tool_url != "")
                .where((ToolinfoDiscovery.expires_at.is_(None)) | (ToolinfoDiscovery.expires_at <= now))
                .order_by(
                    ToolinfoDiscovery.expires_at.is_(None).desc(),
                    ToolinfoDiscovery.expires_at,
                    ToolinfoDiscovery.id,
                )
                .limit(limit)
            ).scalars()
        )
    seeded, skipped, errors = _seed_claims(rows, limit, now)
    seeded += listing_summary["seeded"]
    skipped += listing_summary["skipped"]
    errors += listing_summary["errors"]

    with outbound.managed_session() as session:
        for row in rows[:limit]:
            with db.session_scope() as s:
                if _lock_if_current(s, row) is None:
                    skipped += 1
                    continue
            result = discover_toolinfo_url(row.tool_url, session, tool_name=row.tool_name)
            with db.session_scope() as s:
                if not _publish_result(s, row, result):
                    skipped += 1
                    continue
            graph_enrichment.refresh_tool_names([row.tool_name])
            refreshed += 1
            if result.get("status") == STATUS_FOUND:
                found += 1
            elif result.get("status") == STATUS_NOT_FOUND:
                missing += 1
            else:
                errors += 1
    return {
        "refreshed": refreshed,
        "seeded": seeded,
        "found": found,
        "missing": missing,
        "errors": errors,
        "skipped": skipped,
    }

# SPDX-License-Identifier: GPL-3.0-or-later
"""Official Toolhub OAuth and API client helpers.

Toolhub Evolved never exposes official Toolhub access tokens to the browser.
The browser writes to our CSRF-protected /v1 endpoints; those endpoints use the
per-user grant stored here to call the official Toolhub API.
"""

import math
import re
from collections.abc import Mapping
from datetime import UTC, datetime, timedelta
from http import HTTPStatus
from json import dumps
from typing import NotRequired, TypeAlias, TypedDict, TypeGuard
from urllib.parse import quote, urlencode

import requests
from sqlalchemy import delete
from sqlalchemy.orm import Session

from backend import api_cache, cache_json, canonical_tools, config, db, login_repository, outbound, token_crypto
from backend.models import ToolhubToken, utcnow

DEFAULT_BASE_URL = "https://toolhub.wikimedia.org"
REQUEST_TIMEOUT = 20
TOKEN_REFRESH_SKEW_SECONDS = 60
SCOPES = "read write"
HTTP_NO_CONTENT = 204
USER_AGENT = "toolhub-evolved/0.2 (https://toolhub-evolved.toolforge.org; christophe@aeptus.com)"
_CACHEABLE_MIN_STATUS = 200
_CACHEABLE_MAX_STATUS = 300
TOOLHUB_REAUTH_MESSAGE = "Official Toolhub authorization is required"


class ToolhubAuthError(RuntimeError):
    """Raised when the current user has no usable official Toolhub grant."""


class ToolhubAPIError(RuntimeError):
    """Official Toolhub rejected or failed a request."""

    def __init__(self, status_code: int, payload: object) -> None:
        """Store upstream response details for the caller."""
        super().__init__(f"Toolhub API returned {status_code}")
        self.status_code = status_code
        self.payload = payload


def base_url() -> str:
    """Return the official Toolhub base URL, overridable for tests/staging."""
    return config.toolhub_api_base(DEFAULT_BASE_URL).rstrip("/")


def oauth_client() -> tuple[str, str] | None:
    """Return the OAuth client id/secret configured for official Toolhub."""
    cid = config.toolhub_oauth_client_id()
    secret = config.toolhub_oauth_client_secret()
    return (cid, secret) if cid and secret else None


def configured() -> bool:
    """Report whether Evolved can start the official Toolhub OAuth flow."""
    return oauth_client() is not None


def authorize_url(*, state: str, redirect_uri: str) -> str:
    """Build the official Toolhub authorization URL."""
    client = oauth_client()
    if client is None:
        msg = "Toolhub OAuth is not configured"
        raise ToolhubAuthError(msg)
    params = urlencode(
        {
            "response_type": "code",
            "client_id": client[0],
            "redirect_uri": redirect_uri,
            "scope": SCOPES,
            "state": state,
        }
    )
    return f"{base_url()}/o/authorize/?{params}"


MAX_USERNAME_LENGTH = 255


class OAuthGrant(TypedDict):
    """Validated fields of a Toolhub grant. Preserve extensions on the source mapping."""

    access_token: str
    refresh_token: NotRequired[str | None]
    scope: NotRequired[str | None]
    token_type: NotRequired[str | None]
    expires_in: NotRequired[int | str | None]


class ToolhubProfile(TypedDict):
    """Required account fields on a successful login."""

    id: int | str
    username: str


def _valid_credential(value: object) -> TypeGuard[str]:
    return isinstance(value, str) and bool(value.strip()) and "\r" not in value and "\n" not in value


def _optional_text(value: object, limit: int) -> bool:
    return value is None or (isinstance(value, str) and len(value) <= limit)


def _valid_grant(payload: object) -> TypeGuard[OAuthGrant]:
    if not isinstance(payload, dict) or not _valid_credential(payload.get("access_token")):
        return False
    refresh = payload.get("refresh_token")
    return (
        (refresh is None or refresh == "" or _valid_credential(refresh))
        and _optional_text(payload.get("token_type"), 32)
        and _optional_text(payload.get("scope"), 255)
        and (payload.get("expires_in") is None or _expires_at(payload) is not None)
    )


def _grant_payload(payload: object) -> OAuthGrant:
    if not _valid_grant(payload):
        msg = "Official Toolhub returned an invalid grant"
        raise ToolhubAuthError(msg)
    return payload


def exchange_code(*, code: str, redirect_uri: str) -> OAuthGrant:
    """Exchange an authorization code for official Toolhub tokens."""
    client = oauth_client()
    if client is None:
        msg = "Toolhub OAuth is not configured"
        raise ToolhubAuthError(msg)
    resp = requests.post(
        f"{base_url()}/o/token/",
        data={
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": redirect_uri,
            "client_id": client[0],
            "client_secret": client[1],
        },
        timeout=REQUEST_TIMEOUT,
    )
    try:
        resp.raise_for_status()
        return _grant_payload(resp.json())
    finally:
        outbound.close_response(resp)


def refresh_grant(refresh_token: str) -> OAuthGrant:
    """Refresh an official Toolhub OAuth token."""
    client = oauth_client()
    if client is None:
        msg = "Toolhub OAuth is not configured"
        raise ToolhubAuthError(msg)
    resp = requests.post(
        f"{base_url()}/o/token/",
        data={
            "grant_type": "refresh_token",
            "refresh_token": refresh_token,
            "client_id": client[0],
            "client_secret": client[1],
        },
        timeout=REQUEST_TIMEOUT,
    )
    try:
        resp.raise_for_status()
        return _grant_payload(resp.json())
    finally:
        outbound.close_response(resp)


def _account_id(value: object) -> str:
    if not isinstance(value, (int, str)) or isinstance(value, bool):
        return ""
    text = str(value).strip()
    return text if re.fullmatch(r"[1-9][0-9]{0,63}", text) else ""


def _valid_profile(data: object) -> TypeGuard[ToolhubProfile]:
    if not isinstance(data, dict) or data.get("is_authenticated", True) is not True:
        return False
    username = data.get("username")
    return (
        bool(_account_id(data.get("id")))
        and isinstance(username, str)
        and bool(username.strip())
        and len(username) <= MAX_USERNAME_LENGTH
    )


def current_user(access_token: str) -> ToolhubProfile:
    """Fetch the official Toolhub identity represented by an access token."""
    data, _status = request_with_token("GET", "/api/user/", access_token=access_token)
    if not _valid_profile(data):
        msg = "Official Toolhub did not return an authenticated user"
        raise ToolhubAuthError(msg)
    return data


def account_detail(toolhub_user_id: str | int, access_token: str) -> dict[str, object]:
    """Fetch one official Toolhub account row.

    /api/user/ answers "who holds this token", and its CurrentUser serializer
    carries no social_auth at all -- only the per-account UserDetail row does.
    The Wikimedia global account id therefore cannot be read from the sign-in
    response, however authenticated it is, and has to be asked for separately.
    """
    data, _status = request_with_token("GET", f"/api/users/{toolhub_user_id}/", access_token=access_token)
    return data if isinstance(data, dict) else {}


def wikimedia_global_user_id(profile: Mapping[str, object]) -> str:
    """Return the stable Wikimedia global account id in a Toolhub user row."""
    social_auth = profile.get("social_auth")
    if not isinstance(social_auth, list):
        return ""
    for identity in social_auth:
        if not isinstance(identity, dict) or str(identity.get("provider") or "").casefold() != "wikimedia":
            continue
        value = _account_id(identity.get("uid"))
        if value:
            return value
    return ""


def _expires_at(token_payload: Mapping[str, object]) -> datetime | None:
    raw = token_payload.get("expires_in")
    if not isinstance(raw, (str, int)) or isinstance(raw, bool):
        return None
    try:
        return datetime.now(tz=UTC).replace(tzinfo=None) + timedelta(seconds=int(raw))
    except (ValueError, OverflowError):
        return None


def _locked_grant(s: Session, user_id: int) -> ToolhubToken | None:
    if login_repository.lock_user(s, user_id) is None:
        raise ToolhubAuthError(TOOLHUB_REAUTH_MESSAGE)
    return s.get(ToolhubToken, user_id, with_for_update=True, populate_existing=True)


def store_grant(s: Session, user_id: int, token_payload: OAuthGrant) -> None:
    """Store or replace a grant inside the caller's account transaction."""
    access_token = token_crypto.encrypt(token_payload["access_token"])
    refresh = token_payload.get("refresh_token")
    row = _locked_grant(s, user_id)
    if row is None:
        row = ToolhubToken(user_id=user_id, access_token=access_token)
        s.add(row)
    row.access_token = access_token
    if refresh:
        row.refresh_token = token_crypto.encrypt(refresh)
    row.token_type = str(token_payload.get("token_type") or "Bearer")
    row.scope = str(token_payload.get("scope") or SCOPES)
    row.expires_at = _expires_at(token_payload)
    row.updated_at = utcnow()


def save_grant(user_id: int, token_payload: OAuthGrant) -> None:
    """Store or replace the official Toolhub OAuth grant for a local user."""
    with db.session_scope() as s:
        store_grant(s, user_id, token_payload)


def revoke_local_grant(user_id: int) -> None:
    """Forget a user's local copy of the official Toolhub grant."""
    with db.session_scope() as s:
        login_repository.lock_user(s, user_id)
        revoke_locked_grant(s, user_id)


def revoke_locked_grant(s: Session, user_id: int) -> None:
    """Remove a grant in the transaction already holding its owner's lock."""
    s.execute(delete(ToolhubToken).where(ToolhubToken.user_id == user_id))


def _needs_refresh(row: ToolhubToken) -> bool:
    if row.expires_at is None:
        return False
    return row.expires_at <= utcnow() + timedelta(seconds=TOKEN_REFRESH_SKEW_SECONDS)


def _open_grant(row: ToolhubToken) -> tuple[str, str | None]:
    """Decrypt one stored grant."""
    access = token_crypto.decrypt(row.access_token)
    refresh = token_crypto.decrypt(row.refresh_token) if row.refresh_token else None
    return access, refresh


def _grant_for_user(user_id: int) -> ToolhubToken:
    with db.session_scope() as s:
        row = _locked_grant(s, user_id)
        if row is None:
            raise ToolhubAuthError(TOOLHUB_REAUTH_MESSAGE)
        try:
            access, refresh = _open_grant(row)
        except token_crypto.GrantDecryptionError as exc:
            # Forget only this generation, before releasing the owner lock.
            # Raise after commit so a later login cannot lose its replacement.
            failure = exc
            s.delete(row)
        else:
            return _usable_grant(s, row, access, refresh)
    msg = "Official Toolhub authorization must be renewed"
    raise ToolhubAuthError(msg) from failure


def _usable_grant(s: Session, row: ToolhubToken, access: str, refresh: str | None) -> ToolhubToken:
    """Rotate a single-use refresh token while the grant is locked."""
    if _needs_refresh(row):
        if not refresh:
            msg = "Official Toolhub authorization expired"
            raise ToolhubAuthError(msg)
        refreshed = refresh_grant(refresh)
        access = refreshed["access_token"]
        row.access_token = token_crypto.encrypt(access)
        if rotated := refreshed.get("refresh_token"):
            refresh = rotated
            row.refresh_token = token_crypto.encrypt(refresh)
        row.token_type = str(refreshed.get("token_type") or row.token_type or "Bearer")
        row.scope = str(refreshed.get("scope") or row.scope or SCOPES)
        row.expires_at = _expires_at(refreshed)
        row.updated_at = utcnow()
        s.flush()
    # Detached copy carries plaintext: it is request-scoped and never persisted.
    return ToolhubToken(
        user_id=row.user_id,
        access_token=access,
        refresh_token=refresh,
        token_type=row.token_type,
        scope=row.scope,
        expires_at=row.expires_at,
        updated_at=row.updated_at,
    )


def _json_or_text(resp: requests.Response) -> object:
    try:
        return resp.json()
    except ValueError:
        return {"message": resp.text}


def api_path(path: str, *, what: str) -> str:
    """Return a normalized Toolhub API path, refusing anything outside /api/.

    Anonymous reads may use any endpoint under this prefix. Authenticated
    requests separately construct only known endpoints in _bearer_url.

    1. The path stays under /api/, so neither helper can be steered at /o/token/
       or any other non-API endpoint.
    2. No parent-directory segments. The prefix check alone is not enough:
       urllib3 normalizes dot segments when it builds the request line, so
       "/api/tools/../" is sent as "/api/" and leaves the resource scope the
       route intended. Flask's <name> converter already excludes "/", which
       bounds the climb to one level, but "bounded escape" is still escape.
    """
    normalized = "/" + path.lstrip("/")
    if normalized != "/api/" and not normalized.startswith("/api/"):
        msg = f"{what} are limited to Toolhub /api/"
        raise ValueError(msg)
    if any(part == ".." for part in normalized.split("/")):
        msg = f"{what} may not use parent-directory segments"
        raise ValueError(msg)
    return normalized


def _public_api_url(path: str, params: dict[str, object] | None = None) -> str:
    """Build a fixed anonymous Toolhub API URL for cacheable GET reads."""
    normalized = api_path(path, what="anonymous reads")
    pairs = [(key, value) for key, value in (params or {}).items() if value is not None]
    query = urlencode(pairs, doseq=True)
    return f"{base_url()}{normalized}{('?' + query) if query else ''}"


def _cached_json_payload(hit: api_cache.CachedResponse) -> object:
    """Decode one JSON response stored in the anonymous Toolhub API cache."""
    return cache_json.decode(hit.body)


def public_api_get(
    path: str,
    *,
    params: dict[str, object] | None = None,
    read_cache: bool = True,
) -> object:
    """GET anonymous official Toolhub API JSON, optionally bypassing cached reads.

    Fresh successful responses still update the shared cache. Callers that
    establish a cross-page consistency boundary, such as a complete catalog
    snapshot, must set ``read_cache=False`` so independently cached pages are
    never mistaken for one atomic upstream view.
    """
    url = _public_api_url(path, params)
    if read_cache:
        cached = api_cache.get(url)
        if cached is not None:
            return _cached_json_payload(cached)

    resp = requests.get(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"}, timeout=REQUEST_TIMEOUT)
    try:
        payload = _json_or_text(resp)
        if not resp.ok:
            raise ToolhubAPIError(resp.status_code, payload)

        if _CACHEABLE_MIN_STATUS <= resp.status_code < _CACHEABLE_MAX_STATUS:
            body = resp.content or dumps(payload).encode("utf-8")
            api_cache.put_success(
                url,
                api_cache.CacheableResponse(
                    status=resp.status_code,
                    content_type=resp.headers.get("content-type", "application/json"),
                    body=body,
                    etag=resp.headers.get("etag"),
                    last_modified=resp.headers.get("last-modified"),
                ),
            )
            canonical_tools.ingest_payload(url, body)
        return payload
    finally:
        outbound.close_response(resp)


_JSON: TypeAlias = str | int | float | bool | list["_JSON"] | tuple["_JSON", ...] | dict[str, "_JSON"] | None


def _is_json_value(value: object) -> TypeGuard[_JSON]:
    if isinstance(value, dict):
        return all(isinstance(key, str) for key in value) and all(map(_is_json_value, value.values()))
    if isinstance(value, list | tuple):
        return all(map(_is_json_value, value))
    if isinstance(value, float):
        return math.isfinite(value)
    return isinstance(value, str | int | None)


_FIXED_ENDPOINTS = {
    ("GET", "/api/user/"): "/api/user/",
    ("POST", "/api/tools/"): "/api/tools/",
    ("POST", "/api/lists/"): "/api/lists/",
    ("POST", "/api/user/favorites/"): "/api/user/favorites/",
    ("POST", "/api/crawler/urls/"): "/api/crawler/urls/",
}


def _tool_segment(name: str) -> str:
    if name in {".", ".."} or not re.fullmatch(r"[\w.~+:@-]+", name):
        msg = "official API calls require a single tool name"
        raise ValueError(msg)
    return quote(name, safe="")


def _numeric_segment(identifier: str) -> str:
    if not re.fullmatch(r"[0-9]{1,64}", identifier):
        msg = "official API calls require a numeric identifier"
        raise ValueError(msg)
    return quote(identifier, safe="")


def _bearer_url(method: str, path: str) -> str:
    """Only the configured HTTPS origin and explicit bridge endpoints may receive grants."""
    origin = base_url()
    if not re.fullmatch(r"https://[A-Za-z0-9.-]+(?::[0-9]{1,5})?", origin):
        msg = "Toolhub API base must be an HTTPS origin"
        raise ValueError(msg)
    # Construct every route from literals. Never forward the supplied URL or
    # path, even when it begins with the expected prefix.
    fixed = _FIXED_ENDPOINTS.get((method, path))
    if fixed:
        return origin + fixed
    match method, path.split("/"):
        case "GET", ["", "api", "users", identifier, ""]:
            endpoint = f"/api/users/{_numeric_segment(identifier)}/"
        case "PUT" | "DELETE", ["", "api", "tools", name, ""]:
            endpoint = f"/api/tools/{_tool_segment(name)}/"
        case "PUT", ["", "api", "tools", name, "annotations", ""]:
            endpoint = f"/api/tools/{_tool_segment(name)}/annotations/"
        case "PUT" | "DELETE", ["", "api", "lists", identifier, ""]:
            endpoint = f"/api/lists/{_numeric_segment(identifier)}/"
        case "DELETE", ["", "api", "user", "favorites", name, ""]:
            endpoint = f"/api/user/favorites/{_tool_segment(name)}/"
        case "DELETE", ["", "api", "crawler", "urls", identifier, ""]:
            endpoint = f"/api/crawler/urls/{_numeric_segment(identifier)}/"
        case _:
            msg = "official API calls are limited to supported Toolhub endpoints"
            raise ValueError(msg)
    return origin + endpoint


def request_with_token(method: str, path: str, *, access_token: str, json: object | None = None) -> tuple[object, int]:
    """Call the official Toolhub API with a supplied OAuth access token.

    Raises ValueError for a path that leaves /api/; callers surface that as a
    400 rather than letting a scope-escaping write reach Toolhub.
    """
    url = _bearer_url(method, path)
    try:
        if not _is_json_value(json):
            msg = "invalid official JSON body"
            raise ValueError(msg)
    except RecursionError as exc:
        msg = "official JSON nesting exceeds supported limits"
        raise ValueError(msg) from exc
    resp = requests.request(
        method,
        url,
        headers={"Authorization": f"Bearer {access_token}", "Accept": "application/json"},
        json=json,
        timeout=REQUEST_TIMEOUT,
        allow_redirects=False,
    )
    try:
        if HTTPStatus.MULTIPLE_CHOICES <= resp.status_code < HTTPStatus.BAD_REQUEST:
            raise ToolhubAPIError(HTTPStatus.BAD_GATEWAY, {"message": "unexpected Toolhub redirect"})
        if resp.status_code == HTTP_NO_CONTENT:
            return {"ok": True}, HTTP_NO_CONTENT
        payload = _json_or_text(resp)
        if not resp.ok:
            raise ToolhubAPIError(resp.status_code, payload)
        return payload, resp.status_code
    finally:
        outbound.close_response(resp)


def api_request(user_id: int, method: str, path: str, *, json: object | None = None) -> tuple[object, int]:
    """Call the official Toolhub API using a stored user grant."""
    grant = _grant_for_user(user_id)
    return request_with_token(method, path, access_token=grant.access_token, json=json)

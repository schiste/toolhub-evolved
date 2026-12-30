# SPDX-License-Identifier: GPL-3.0-or-later
"""Official Toolhub OAuth 2.0 sign-in.

The consumer is registered on toolhub.wikimedia.org with the callback
https://<tool>.toolforge.org/oauth/callback and read/write scopes. A successful
grant gives Evolved both identity (GET /api/user/) and the authorization needed
to perform official Toolhub writes on the user's behalf.
"""

import logging
import secrets
from typing import NewType
from urllib.parse import quote, unquote

import requests
from flask import Blueprint, jsonify, redirect, request, session, url_for
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from werkzeug.wrappers import Response

from backend import authz, config, db, people_index, security, toolhub
from backend.models import User

oauth_bp = Blueprint("oauth", __name__)

HTTP_UNAVAILABLE = 503
HTTP_NOT_FOUND = 404
_log = logging.getLogger(__name__)


# Only known protocol errors can be logged. Upstream descriptions, arbitrary
# error names and exception messages may contain credentials or user details.
def _log_provider_failure(payload: object) -> None:
    """Only log static messages, never provider text or exception details."""
    match payload:
        case {"error": "invalid_client"}:
            _log.warning("oauth sign-in failed: invalid_client")
        case {"error": "invalid_grant"}:
            _log.warning("oauth sign-in failed: invalid_grant")
        case {"error": "invalid_request"}:
            _log.warning("oauth sign-in failed: invalid_request")
        case {"error": "invalid_scope"}:
            _log.warning("oauth sign-in failed: invalid_scope")
        case {"error": "unsupported_grant_type"}:
            _log.warning("oauth sign-in failed: unsupported_grant_type")
        case _:
            _log_authorization_failure(payload)


def _log_authorization_failure(payload: object) -> None:
    match payload:
        case {"error": "access_denied"}:
            _log.warning("oauth sign-in failed: access_denied")
        case {"error": "redirect_uri_mismatch"}:
            _log.warning("oauth sign-in failed: redirect_uri_mismatch")
        case {"error": "server_error"}:
            _log.warning("oauth sign-in failed: server_error")
        case {"error": "temporarily_unavailable"}:
            _log.warning("oauth sign-in failed: temporarily_unavailable")
        case {"error": "unauthorized_client"}:
            _log.warning("oauth sign-in failed: unauthorized_client")


def _login_failed(reason: str) -> Response:
    """Keep operator diagnostics separate from the generic sign-in response."""
    _log.warning("oauth sign-in failed: %s", reason)
    return redirect("/?login=error")


def _token_rejected(response: requests.Response | None) -> Response:
    if response is None:
        return _login_failed("token endpoint returned HTTP ?")
    try:
        payload = response.json()
    except (ValueError, RecursionError):
        # Non-JSON and deeply nested bodies still have a useful HTTP status.
        payload = None
    _log_provider_failure(payload)
    _log.warning("oauth sign-in failed: token endpoint returned HTTP %d", response.status_code)
    return redirect("/?login=error")


def configured() -> bool:
    """Report whether the official Toolhub OAuth client is configured."""
    return toolhub.configured()


def _loopback_request() -> bool:
    """Return whether the current request is clearly local development."""
    host = request.host.lower()
    if host.startswith("["):
        host = host[1:].split("]", 1)[0]
    elif host.count(":") == 1:
        host = host.rsplit(":", 1)[0]
    return host in {"localhost", "127.0.0.1", "::1"}


def dev_login_available() -> bool:
    """Report whether local-only development sign-in is available for this request."""
    return config.local_development() and config.toolhub_dev_login() == "1" and _loopback_request()


def _safe_next() -> str:
    """Keep local dev-login redirects same-origin and inside the SPA."""
    value = str(request.args.get("next") or "/my-tools")
    path = unquote(value.partition("?")[0].partition("#")[0])
    # Browsers can normalize backslashes and discard control characters.
    # Check the decoded path while preserving the original query and fragment.
    if (
        not value.startswith("/")
        or path.startswith(("//", "/oauth/"))
        or "\\" in path
        or any(char < " " for char in path)
        or any(segment in {".", ".."} for segment in path.split("/"))
    ):
        return "/my-tools"
    return "/" + quote(value[1:], safe="/?&=+%#;:@!$'()*,-._~")


def _clean_dev_identity() -> tuple[str, str]:
    """Resolve the local dev identity without trusting oversized query values."""
    username = str(request.args.get("username") or config.toolhub_dev_username() or "Local developer").strip()
    username = username[:255] or "Local developer"
    toolhub_user_id = str(request.args.get("user_id") or config.toolhub_dev_user_id() or "local-dev").strip()
    toolhub_user_id = toolhub_user_id[:64] or "local-dev"
    return toolhub_user_id, username


def _set_session(uid: int, epoch: int) -> None:
    """Issue the Evolved session cookie used by OAuth and local dev sign-in."""
    session.clear()
    session.permanent = True
    session["uid"] = uid
    session["epoch"] = epoch
    session["csrf"] = secrets.token_urlsafe(32)


@oauth_bp.route("/oauth/dev-login")
def oauth_dev_login() -> Response:
    """Create a local-only Evolved session for testing signed-in pages."""
    if not dev_login_available():
        resp = jsonify({"error": "local development sign-in is not enabled"})
        resp.status_code = HTTP_NOT_FOUND
        return resp
    toolhub_user_id, username = _clean_dev_identity()
    with db.session_scope() as s:
        user = s.execute(select(User).where(User.wm_sub == toolhub_user_id)).scalar_one_or_none()
        if user is None:
            user = User(
                wm_sub=toolhub_user_id,
                username=username,
                role=authz.role_for_login(toolhub_user_id, username),
            )
            s.add(user)
            s.flush()
        else:
            user.username = username
            user.role = authz.role_for_login(toolhub_user_id, username, user.role)
        people_index.link_user(s, user)
        uid, epoch = user.id, user.session_epoch or 0
    toolhub.revoke_local_grant(uid)
    _set_session(uid, epoch)
    return redirect(_safe_next())


def _callback_url() -> str | None:
    """Return the externally registered OAuth callback URL, or None if unknown.

    url_for(_external=True) builds this from the request's Host header, and the
    scheme from X-Forwarded-Proto — both attacker-controlled. Toolhub echoes the
    redirect_uri it is given, so a poisoned Host on /oauth/login is a way to aim
    the authorization code at another origin. In production the URL therefore
    comes only from TOOLHUB_EVOLVED_BASE_URL; header derivation stays available
    for local development, where there is no registered callback to protect.
    """
    base = config.toolhub_evolved_base_url()
    if base:
        return f"{base}/oauth/callback"
    if config.local_development():
        scheme = request.headers.get("X-Forwarded-Proto") or request.scheme
        return url_for("oauth.oauth_callback", _external=True, _scheme=scheme)
    return None


@oauth_bp.route("/oauth/login")
def oauth_login() -> Response:
    """Start the flow: remember a state nonce, send the browser to Toolhub."""
    callback = _callback_url()
    if not configured() or callback is None:
        resp = jsonify({"error": "Toolhub OAuth is not configured on this server"})
        resp.status_code = HTTP_UNAVAILABLE
        return resp
    state = secrets.token_urlsafe(16)
    session["oauth_state"] = state
    session["oauth_redirect_uri"] = callback
    return redirect(toolhub.authorize_url(state=state, redirect_uri=callback))


def _callback_preconditions(state: object, redirect_uri: object) -> Response | str:
    """Return the validated redirect URI or a refusal before the token exchange."""
    if not configured():
        return _login_failed("Toolhub OAuth is not configured")
    if not isinstance(redirect_uri, str):
        return _login_failed("no trusted callback URL (set TOOLHUB_EVOLVED_BASE_URL)")
    if not state or not request.args.get("code"):
        return _login_failed("callback arrived without a stored state or a code")
    if not secrets.compare_digest(str(request.args.get("state", "")), str(state)):
        return _login_failed("state mismatch (stale tab, or the session was replaced mid-flow)")
    return redirect_uri


_ToolhubUserId = NewType("_ToolhubUserId", str)
_WikimediaGlobalId = NewType("_WikimediaGlobalId", str)


def _persist_login(
    *,
    toolhub_user_id: _ToolhubUserId,
    username: str,
    wikimedia_global_user_id: _WikimediaGlobalId,
    token_payload: toolhub.OAuthGrant,
) -> tuple[int, int]:
    """Commit the authentication authority without touching derived identity rows."""

    def persist() -> tuple[int, int]:
        with db.session_scope() as s:
            user = s.execute(select(User).where(User.wm_sub == toolhub_user_id)).scalar_one_or_none()
            if user is None:
                user = User(
                    wm_sub=toolhub_user_id,
                    username=username,
                    wikimedia_global_user_id=wikimedia_global_user_id or None,
                    role=authz.role_for_login(toolhub_user_id, username),
                )
                s.add(user)
                s.flush()
            else:
                user.username = username
                user.wikimedia_global_user_id = wikimedia_global_user_id or user.wikimedia_global_user_id
                user.role = authz.role_for_login(toolhub_user_id, username, user.role)
            toolhub.store_grant(s, user.id, token_payload)
            return user.id, user.session_epoch or 0

    return db.run_with_lock_retry(persist)


def _global_user_id_at_login(toolhub_user_id: _ToolhubUserId, access_token: str) -> str:
    """Read the Wikimedia global account id from the account's own Toolhub row.

    Sign-in identity comes from /api/user/, whose CurrentUser serializer has no
    social_auth, so extracting the global id from it returned "" on every login
    this codebase has ever performed and the column stayed NULL. It was filled
    only out of band, when a reconciliation pass copied it from the account
    projection -- so between a first sign-in and the next pass an account was
    fully authenticated and yet had no Wikimedia identity, which is what refused
    digest subscriptions with an instruction the person could not act on.

    A failure here must not fail the sign-in. Authentication already succeeded,
    and the reconciliation pass remains the backstop it always was.
    """
    try:
        return toolhub.wikimedia_global_user_id(toolhub.account_detail(toolhub_user_id, access_token))
    except (requests.RequestException, toolhub.ToolhubAPIError, toolhub.ToolhubAuthError, ValueError) as exc:
        _log.warning("could not read the Wikimedia global account id: %s", type(exc).__name__)
        return ""


@oauth_bp.route("/oauth/callback")
def oauth_callback() -> Response:
    """Exchange the code, fetch the Toolhub user, sign into Evolved."""
    state = session.pop("oauth_state", None)
    redirect_uri = _callback_preconditions(state, session.pop("oauth_redirect_uri", None) or _callback_url())
    if not isinstance(redirect_uri, str):
        return redirect_uri
    try:
        token_payload = toolhub.exchange_code(code=request.args["code"], redirect_uri=redirect_uri)
        profile = toolhub.current_user(token_payload["access_token"])
        toolhub_user_id = _ToolhubUserId(str(profile["id"]).strip())
        username = profile["username"]
        wikimedia_global_user_id = _WikimediaGlobalId(
            toolhub.wikimedia_global_user_id(profile)
            or _global_user_id_at_login(toolhub_user_id, token_payload["access_token"])
        )
    except toolhub.ToolhubAPIError as exc:
        _log_provider_failure(exc.payload)
        _log.warning("oauth sign-in failed: Toolhub rejected the exchange (HTTP %d)", exc.status_code)
        return redirect("/?login=error")
    except requests.HTTPError as exc:
        return _token_rejected(exc.response)
    except (requests.RequestException, toolhub.ToolhubAuthError, KeyError, ValueError) as exc:
        return _login_failed(f"{type(exc).__name__} during the exchange")
    try:
        uid, epoch = _persist_login(
            toolhub_user_id=toolhub_user_id,
            username=username,
            wikimedia_global_user_id=wikimedia_global_user_id,
            token_payload=token_payload,
        )
    except SQLAlchemyError as exc:
        reason = (
            "local database remained locked" if db.is_transient_lock_error(exc) else "local database rejected login"
        )
        return _login_failed(reason)
    _set_session(uid, epoch)
    return redirect("/")


@oauth_bp.route("/oauth/logout", methods=["POST"])
def oauth_logout() -> Response:
    """Drop the server session and return to the (read-only) home page.

    POST-only: as a GET this was reachable from any third-party page through an
    <img> tag or a plain link, so anyone could sign the user out — and now that
    sign-out bumps the session epoch, that would also strand their other
    sessions. POST plus SameSite=Lax stops the browser attaching the cookie to a
    cross-site submission at all, and the CSRF token is checked so this endpoint
    is guarded like every other write.
    """
    if not security.csrf_ok(request.form.get("csrf", "")):
        return redirect("/?logout=error")
    uid = session.get("uid")
    if isinstance(uid, int):
        toolhub.revoke_local_grant(uid)
        # Strand every cookie already issued to this user, not just this browser's.
        with db.session_scope() as s:
            user = s.get(User, uid)
            if user is not None:
                user.session_epoch = (user.session_epoch or 0) + 1
    session.clear()
    return redirect("/")

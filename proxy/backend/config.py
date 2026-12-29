# SPDX-License-Identifier: GPL-3.0-or-later
"""Typed deployment settings, read at startup or when an optional job starts."""

import os
import secrets
from collections.abc import Sequence

DEV_ENV = "TOOLHUB_INSECURE_COOKIES"
TRUSTED_HOSTS_ENV = "TOOLHUB_TRUSTED_HOSTS"
DEFAULT_TRUSTED_HOSTS = ("toolhub-evolved.toolforge.org",)
# IPv6 loopback is listed for intent, not because it works. Werkzeug's
# host_is_trusted splits a Host header into ("[::1]", "8000") and then compares
# each entry after ref.partition(":")[0], which collapses every spelling of an
# IPv6 reference - "[::1]", "::1", ".::1" - to an empty string. No entry can
# match a bracketed IPv6 host, so such a request is refused with 400 before
# oauth._loopback_request() runs. Recorded here so the limitation is visible
# where someone enabling IPv6 will look; the parsing itself is covered by
# test_loopback_request_recognises_every_local_host_form.
LOCAL_TRUSTED_HOSTS = ("localhost", "127.0.0.1", "[::1]")


def session_secret(secret_key: str | None) -> str:
    """Resolve the session signing key, failing closed when it is unset.

    A per-process random key is not a safe default in production: every worker
    signs sessions with a different value, so sign-in appears to work and then
    randomly forgets users, with nothing in the logs to say why. Refusing to
    start makes the misconfiguration loud. Local development already announces
    itself with TOOLHUB_INSECURE_COOKIES=1, so that is the one place an
    ephemeral key is still allowed.
    """
    explicit = secret_key or toolhub_secret_key()
    if explicit:
        return explicit
    if local_development():
        return secrets.token_hex(32)
    msg = (
        "TOOLHUB_SECRET_KEY is required: without a stable value each worker signs "
        f"sessions with a different key. Set it, or set {DEV_ENV}=1 for local development."
    )
    raise RuntimeError(msg)


def trusted_hosts(explicit: Sequence[str] | None) -> list[str]:
    """Resolve the exact hosts Flask may accept before routing a request."""
    if explicit is not None:
        hosts = [host.strip() for host in explicit if host.strip()]
    elif TRUSTED_HOSTS_ENV in os.environ:
        hosts = [host.strip() for host in os.environ[TRUSTED_HOSTS_ENV].split(",") if host.strip()]
    elif local_development():
        hosts = list(LOCAL_TRUSTED_HOSTS)
    else:
        hosts = list(DEFAULT_TRUSTED_HOSTS)
    if not hosts:
        msg = f"{TRUSTED_HOSTS_ENV} must contain at least one host"
        raise RuntimeError(msg)
    return list(dict.fromkeys(hosts))


def local_development() -> bool:
    """Only an explicit opt-in permits insecure local cookies."""
    return os.environ.get(DEV_ENV) == "1"


def proxy_hops() -> int:
    """Reject invalid forwarding trust before initializing application state."""
    raw = os.environ.get("TOOLHUB_PROXYFIX_X_FOR") or "0"
    msg = "TOOLHUB_PROXYFIX_X_FOR must be a non-negative integer"
    try:
        hops = int(raw)
    except ValueError:
        raise RuntimeError(msg) from None
    if hops < 0:
        raise RuntimeError(msg)
    return hops


def toolhub_db_url() -> str | None:
    """Read the toolhub db url setting."""
    return os.environ.get("TOOLHUB_DB_URL")


def role_members(name: str) -> str:
    """Read the role members setting."""
    return os.environ.get(name, "")


def digest_signing_secret() -> str | None:
    """Read the digest signing secret setting."""
    return os.environ.get("DIGEST_SIGNING_SECRET")


def toolhub_secret_key() -> str | None:
    """Read the toolhub secret key setting."""
    return os.environ.get("TOOLHUB_SECRET_KEY")


def digest_max_publication_lateness_days() -> str:
    """Read the digest max publication lateness days setting."""
    return os.environ.get("DIGEST_MAX_PUBLICATION_LATENESS_DAYS", "")


def digest_meta_domain() -> str:
    """Read the digest meta domain setting."""
    return os.environ.get("DIGEST_META_DOMAIN", "meta.wikimedia.org")


def digest_backfill_days() -> str:
    """Read the digest backfill days setting."""
    return os.environ.get("DIGEST_BACKFILL_DAYS", "")


def liftwing_api_url() -> str:
    """Read the liftwing api url setting."""
    return os.environ.get("LIFTWING_API_URL", "")


def liftwing_user_agent(default: str) -> str:
    """Read the liftwing user agent setting."""
    return os.environ.get("LIFTWING_USER_AGENT", default)


def liftwing_model() -> str:
    """Read the liftwing model setting."""
    return os.environ.get("LIFTWING_MODEL", "")


def digest_public_base_url(default: str) -> str:
    """Read the digest public base url setting."""
    return os.environ.get("DIGEST_PUBLIC_BASE_URL", default)


def digest_meta_base_title() -> str:
    """Read the digest meta base title setting."""
    return os.environ.get("DIGEST_META_BASE_TITLE", "")


def liftwing_timeout_seconds(default: int) -> int:
    """Read the liftwing timeout seconds setting."""
    return max(1, int(os.environ.get("LIFTWING_TIMEOUT_SECONDS", default)))


def toolhub_github_token() -> str:
    """Read the toolhub github token setting."""
    return os.environ.get("TOOLHUB_GITHUB_TOKEN", "")


def toolhub_github_repository() -> str | None:
    """Read the toolhub github repository setting."""
    return os.environ.get("TOOLHUB_GITHUB_REPOSITORY")


def toolhub_github_issue_labels() -> str:
    """Read the toolhub github issue labels setting."""
    return os.environ.get("TOOLHUB_GITHUB_ISSUE_LABELS", "")


def liftwing_concurrency() -> str:
    """Read the liftwing concurrency setting."""
    return os.environ.get("LIFTWING_CONCURRENCY", "")


def toolhub_job_summary_file() -> str | None:
    """Read the toolhub job summary file setting."""
    return os.environ.get("TOOLHUB_JOB_SUMMARY_FILE")


def toolhub_dev_login() -> str | None:
    """Read the toolhub dev login setting."""
    return os.environ.get("TOOLHUB_DEV_LOGIN")


def toolhub_evolved_base_url() -> str:
    """Read the toolhub evolved base url setting."""
    return os.environ.get("TOOLHUB_EVOLVED_BASE_URL", "").rstrip("/")


def toolhub_dev_username() -> str | None:
    """Read the toolhub dev username setting."""
    return os.environ.get("TOOLHUB_DEV_USERNAME")


def toolhub_dev_user_id() -> str | None:
    """Read the toolhub dev user id setting."""
    return os.environ.get("TOOLHUB_DEV_USER_ID")


def budget_setting(name: str) -> str:
    """Read the budget setting setting."""
    return os.environ.get(name, "")


def toolhub_token_key() -> str | None:
    """Read the toolhub token key setting."""
    return os.environ.get("TOOLHUB_TOKEN_KEY")


def toolhub_asset_cache_dir(default: str) -> str:
    """Read the toolhub asset cache dir setting."""
    return os.environ.get("TOOLHUB_ASSET_CACHE_DIR", default)


def toolhub_oauth_client_id() -> str:
    """Read the toolhub oauth client id setting."""
    return os.environ.get("TOOLHUB_OAUTH_CLIENT_ID", "")


def toolhub_oauth_client_secret() -> str:
    """Read the toolhub oauth client secret setting."""
    return os.environ.get("TOOLHUB_OAUTH_CLIENT_SECRET", "")


def toolhub_api_base(default: str) -> str:
    """Read the toolhub api base setting."""
    return os.environ.get("TOOLHUB_API_BASE", default)


CONFIG_PATH_ENV = "TOOLHUB_REPLICA_CONFIG"


def toolhub_replica_config(default: str) -> str:
    """Read the toolhub replica config setting."""
    return os.environ.get(CONFIG_PATH_ENV, default)


def wikimedia_account_name() -> str:
    """Read the wikimedia account name setting."""
    return os.environ.get("WIKIMEDIA_ACCOUNT_NAME", "")


def wikimedia_access_token() -> str:
    """Read the wikimedia access token setting."""
    return os.environ.get("WIKIMEDIA_ACCESS_TOKEN", "")


def wikimedia_user_agent(default: str) -> str:
    """Read the wikimedia user agent setting."""
    return os.environ.get("WIKIMEDIA_USER_AGENT", default)


def toolhub_job_guard_dir() -> str | None:
    """Read the toolhub job guard dir setting."""
    return os.environ.get("TOOLHUB_JOB_GUARD_DIR")

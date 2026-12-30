# SPDX-License-Identifier: GPL-3.0-or-later
"""Shared presentation rules for frozen editions and subscription messages."""

from __future__ import annotations

from typing import TYPE_CHECKING
from urllib.parse import urlparse

from backend import config

if TYPE_CHECKING:
    from backend.models import DigestEdition

EVOLVED_PUBLIC_BASE_DEFAULT = "https://toolhub-evolved.toolforge.org"


def public_base_url() -> str:
    """Return the configured public origin used by frozen digest links."""
    value = config.digest_public_base_url(EVOLVED_PUBLIC_BASE_DEFAULT).strip().rstrip("/")
    parsed = urlparse(value)
    if (
        parsed.scheme != "https"
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.port not in (None, 443)
        or parsed.path not in ("", "/")
        or parsed.params
        or parsed.query
        or parsed.fragment
    ):
        message = "DIGEST_PUBLIC_BASE_URL must be an HTTPS origin"
        raise ValueError(message)
    return value


def wiki_plaintext(value: object) -> str:
    """Render untrusted prose as visible text without activating wikitext syntax."""
    replacements = {
        "&": "&#38;",
        "'": "&#39;",
        "*": "&#42;",
        "#": "&#35;",
        ";": "&#59;",
        ":": "&#58;",
        "<": "&#60;",
        "=": "&#61;",
        ">": "&#62;",
        "[": "&#91;",
        "]": "&#93;",
        "{": "&#123;",
        "|": "&#124;",
        "}": "&#125;",
    }
    return "".join(replacements.get(character, character) for character in str(value))


def edition_marker(edition: DigestEdition) -> str:
    """Return the immutable cross-channel idempotency marker for an edition."""
    return f"<!-- toolhub-evolved-digest:{edition.cadence}:{edition.edition_key}:{edition.language_code} -->"

# SPDX-License-Identifier: GPL-3.0-or-later
"""Stable identity and publication rules shared by inference and projection."""

from hashlib import sha256

from backend import wiki_sources

SPECIAL_GADGETS = "Special:Gadgets"


def gadget_url(wiki: str, name: str) -> str:
    """Return the public page describing one gadget.

    `Special:Gadgets` is the wiki's own account of what it offers, and it gives
    every gadget an anchor of its own. It is the only page that exists for a
    gadget without anybody creating one, which is what makes it usable for all
    of them rather than the handful with documentation.
    """
    return f"{wiki_sources.page_url(wiki, SPECIAL_GADGETS)}#gadget-{name}"


STATUS_READY = "ready"
STATUS_REJECTED = "rejected"


def gadget_fingerprint(description: str, body: str) -> str:
    """Return the key a gadget answer is tied to: a hash of the text it read.

    Both inputs, because the lane now sends both: the code, which is the
    evidence, and the wiki's one-line description, which is the only
    human-written sentence about the gadget. An answer has to go stale when
    either moves, so hashing only one would leave an inference standing that
    was read from text nobody can see any more.

    `body` arrives already hashed, as `wiki_gadgets.body_fingerprint`, because
    the fetcher computed it when it read the code and re-hashing tens of
    thousands of characters here would buy nothing.

    Whitespace in the description is collapsed first so a reflowed message is
    not mistaken for a rewritten one; 10,049 descriptions re-asked over a stray
    newline would cost the entire lane's budget for no new answer.
    """
    collapsed = " ".join((description or "").split())
    return sha256(f"{body or ''}\n{collapsed}".encode()).hexdigest()

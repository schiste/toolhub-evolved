# SPDX-License-Identifier: GPL-3.0-or-later
"""Catalogue records for the gadgets a wiki declares.

A gadget is a tool. It has a name, code anyone can read, an author, and users
who switch it on. It has never had a catalogue entry only because nobody
writes a toolinfo.json for one, and Toolhub's catalog knows exactly the tools
somebody registered. Everything needed to describe a gadget is already public
on the wiki that runs it, so this module writes the record nobody wrote.

It writes into `CanonicalToolCache` because in this codebase that table is what
"a tool exists" means: cards, facets, search and authorship are all reached by
looking a name up in it. A separate table would leave gadgets visible to
nothing. The row carries `SOURCE_WIKI_GADGET`, which is both what stops a
catalog snapshot deleting it and what stops the projection reporting that
Toolhub said any of this.

Only what the wiki actually declares is projected. That now includes the
description: MediaWiki keeps one in the interface message
`MediaWiki:Gadget-<name>`, `backend.gadget_inventory` reads it, and this lane
publishes it. It is a transcription like every other field here -- the wiki's
own community wrote that sentence for its own users -- which is why gadgets are
described without ever being sent to the language model that `inference_enrichment`
runs for user scripts. A missing description is still a gap somebody can fill;
an inferred one would be this codebase putting words in a maintainer's mouth.

It is in the wiki's language rather than English, because that is the language
it was written in and translating it here would make the catalogue the author
of a sentence it only carries.
"""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, NotRequired

from backend import gadget_inventory, wiki_replica, wiki_sources, wiki_tool_store
from backend.inference_contracts import gadget_url
from backend.sync import SOURCE_WIKI_GADGET
from backend.wikimedia_urls import without_format_marks

if TYPE_CHECKING:
    from sqlalchemy.orm import Session

    from backend.models import WikiGadget

TOOL_TYPE = "gadget"
NAME_PREFIX = "gadget"
MAX_TOOL_NAME = 255
# The row is rewritten by this lane's own job rather than fetched again from
# Toolhub, so freshness tracks that cadence and not the catalog's.
FRESH_SECONDS = 7 * 24 * 60 * 60
STALE_SECONDS = 30 * 24 * 60 * 60

# Catalogue names are compared by a database that folds case and ignores
# invisible marks. Building them out of one lowercase alphabet means two
# spellings the database calls equal cannot arrive here looking different.
UNSAFE_RE = re.compile(r"[^a-z0-9.]+")

# What a gadget is written in, read off the files it actually ships rather
# than guessed. Declared ResourceLoader dependencies are deliberately not
# projected: `mediawiki.util` is a module name, not a technology a reader of
# the catalogue is looking for.
LANGUAGE_BY_SUFFIX = ((".js", "JavaScript"), (".css", "CSS"), (".json", "JSON"))

COUNT_FIELDS = ("declared", "hidden", "unnamed", "duplicate", "conflicted", "written", "unchanged", "retired")


def _slug(value: str) -> str:
    return UNSAFE_RE.sub("-", without_format_marks(str(value or "")).casefold()).strip("-.")


def tool_name(wiki: str, name: str) -> str:
    """Return the catalogue name for one wiki's gadget, or "" if it has none.

    Both halves are required. A gadget whose name survives slugging as nothing
    -- one written entirely in a non-Latin script, say -- gets no entry rather
    than an entry called after its wiki alone, which would collide with every
    other such gadget there.
    """
    wiki_part, name_part = _slug(wiki), _slug(name)
    if not (wiki_part and name_part):
        return ""
    return f"{NAME_PREFIX}-{wiki_part}-{name_part}"[:MAX_TOOL_NAME]


def wiki_prefix(wiki: str) -> str:
    """Return the catalogue-name prefix every gadget of one wiki shares."""
    return f"{NAME_PREFIX}-{_slug(wiki)}-"


def _languages(pages: list[str]) -> list[str]:
    # Casefolded because the definition parser accepts a suffix that way, and a
    # gadget shipping `Foo.JS` is written in JavaScript either way.
    folded = [page.casefold() for page in pages]
    return [language for suffix, language in LANGUAGE_BY_SUFFIX if any(page.endswith(suffix) for page in folded)]


class _ToolInfo(wiki_tool_store.WikiRecord):
    """Published catalogue fields transcribed from this wiki."""

    name: str
    title: str
    tool_type: str
    for_wikis: list[str]
    created_date: NotRequired[str]
    modified_date: NotRequired[str]
    license: NotRequired[str]
    author: NotRequired[list[dict[str, str]]]
    technology_used: NotRequired[list[str]]
    repository: NotRequired[str]
    description: NotRequired[str]


def toolinfo_record(gadget: WikiGadget) -> _ToolInfo:
    """Return the toolinfo the wiki's own declaration amounts to.

    Every field here is a transcription. `title` is the name the wiki gives the
    gadget, `for_wikis` is where it runs, `repository` is the page its code
    lives on, `description` is the interface message the wiki shows on
    Special:Gadgets. Nothing is inferred, and fields the wiki says nothing
    about -- audiences, a bug tracker -- are absent rather than filled with a
    plausible guess.

    `license` is a transcription too, of the only document that speaks to it.
    No gadget declares a licence and the Terms of Use license every one of them
    anyway, so the field is read off the Terms rather than the page, and off
    `created_date` for the version. It is the single field here whose source is
    the site rather than the gadget, and it is absent for exactly the gadgets
    `created_date` is absent for, because an undated page cannot be placed on
    either side of the Terms change.

    `created_date`, `modified_date` and `author` are the fields the declaration
    does not carry itself: they come from the code pages' own history, stamped
    on the inventory row by `backend.gadget_creation_dates` and
    `backend.wiki_edit_dates`. All three are still transcriptions -- the wiki
    recorded those revisions -- and all three are omitted, never guessed, when
    blank.

    `author` has no equivalent of the user-script fallback, because a gadget has
    no owner to fall back to: `MediaWiki:Gadget-HotCat.js` sits in a namespace
    that belongs to the wiki, and its title names a namespace rather than a
    person. Whoever created the oldest of its code pages is the only claim the
    wiki makes, so a gadget no replica has answered for publishes no author --
    which is what every gadget record did before this field existed.
    """
    pages = list(gadget.pages or [])
    record: _ToolInfo = {
        "name": tool_name(gadget.wiki, gadget.name),
        "title": gadget.name,
        "url": gadget_url(gadget.wiki, gadget.name),
        "tool_type": TOOL_TYPE,
        "for_wikis": [gadget.wiki],
    }
    if created := wiki_replica.iso_timestamp(gadget.created_at_wiki or ""):
        # The oldest first revision among the gadget's code pages: when the
        # gadget began to exist, not when this catalogue noticed it. Absent
        # rather than approximated wherever no replica has answered.
        record["created_date"] = created
        # The licence follows from that same date. It is the one field here the
        # wiki does not state per gadget and still binds for every one of them,
        # and the version depends on when the code was first published -- see
        # `wiki_sources.content_license`. Always named, never blank: the only
        # thing that function rejects is a malformed date, and `iso_timestamp`
        # has already ruled one out to get here.
        record["license"] = wiki_sources.content_license(created)
    if touched := wiki_replica.iso_timestamp(gadget.touched_at_wiki or ""):
        # The newest current revision among the code pages: when the gadget was
        # last actually changed. Distinct from `last_seen_at` on the inventory
        # row, which is when this catalogue last read the wiki -- publishing
        # that would report every gadget as updated on whatever schedule the
        # census happens to run.
        record["modified_date"] = touched
    if gadget.first_author_wiki:
        # Whoever created the code page that supplied `created_date` above. The
        # gadget namespace is administrator-only, so this is reliably somebody
        # who could write there rather than the wider set of people who have
        # edited the gadget since -- the catalogue claims an author, not a
        # contributor list.
        record["author"] = [{"name": gadget.first_author_wiki, "wiki_username": gadget.first_author_wiki}]
    if description := (gadget.description or "").strip():
        # The wiki's own words, in the wiki's own language. Omitted when the
        # message was never written or reduced to nothing but markup, so a
        # gadget reads as having no description rather than an empty one.
        record["description"] = description
    if pages:
        record["repository"] = wiki_sources.page_url(gadget.wiki, f"{wiki_sources.GADGET_PREFIX}{pages[0]}")
    if languages := _languages(pages):
        record["technology_used"] = languages
    return record


def _wanted(gadgets: list[WikiGadget], counts: dict[str, int]) -> dict[str, _ToolInfo]:
    """Return the record each catalogue name should hold, counting what is left out."""
    wanted: dict[str, _ToolInfo] = {}
    for gadget in gadgets:
        counts["declared"] += 1
        if gadget.hidden:
            # A hidden gadget cannot be switched on from preferences: it is
            # machinery another gadget loads, not something a reader chooses.
            # The inventory records it; deciding it is not a tool is this
            # module's job, and this is where that decision is made.
            counts["hidden"] += 1
        elif not (name := tool_name(gadget.wiki, gadget.name)):
            counts["unnamed"] += 1
        elif name in wanted:
            # Two gadget names that slug to one catalogue name. The first wins,
            # as it does everywhere else in this lane, and the loss is counted
            # rather than silently absorbed.
            counts["duplicate"] += 1
        else:
            wanted[name] = toolinfo_record(gadget)
    return wanted


def _records(session: Session, wiki: str, counts: dict[str, int]) -> dict[str, _ToolInfo]:
    return _wanted(gadget_inventory.live(session, wiki), counts)


def synchronize(wiki: str) -> dict[str, str | int]:
    """Bring one wiki's catalogue entries in step with its stored inventory.

    Reads no wiki. `gadget_inventory` is the only thing that talks to MediaWiki
    in this lane; this rebuilds records from what it stored, so re-deciding what
    counts as a tool costs nothing and never depends on a wiki being reachable.
    """
    source = wiki_tool_store.WikiSource(
        source=SOURCE_WIKI_GADGET,
        prefix=wiki_prefix(wiki),
        retirement_reason="gadget_retired",
        fresh_seconds=FRESH_SECONDS,
        stale_seconds=STALE_SECONDS,
    )
    return wiki_tool_store.synchronize(wiki, source, COUNT_FIELDS, _records)

# SPDX-License-Identifier: GPL-3.0-or-later
"""Public read-only endpoints over one wiki's user-script directory.

Everything here reads what `backend.userscript_projection` last wrote. Nothing
in this module decides what a distinct script is, ranks anything, or recounts
demand -- if an answer here disagrees with the directory, this module is wrong.

Every response carries the coverage of the wiki it answers for. A directory is
built from a census that has to crawl thousands of pages, so an empty or thin
answer usually means "this wiki has not been swept", not "this wiki has no user
scripts" -- and a reader who cannot tell those apart will draw exactly the wrong
conclusion from a quiet result.
"""

from flask import Blueprint, Response, jsonify, request

from backend import db, directory_repository, security
from backend import userscript_coverage as coverage_index
from backend import userscript_directory as directory
from backend import v1_common as common
from backend.models import (
    UserScriptDirectoryEntry,
)

v1_userscripts_bp = Blueprint("v1_userscripts", __name__)

DEFAULT_LIMIT = 25
MAX_LIMIT = 200
TIERS = (directory.TIER_ACTIVE, directory.TIER_ARCHIVE)


def _limit(raw: str) -> int:
    """Clamp a caller's page size into [1, MAX_LIMIT], defaulting on nonsense."""
    try:
        return max(1, min(MAX_LIMIT, int(raw))) if raw else DEFAULT_LIMIT
    except ValueError:
        return DEFAULT_LIMIT


def _offset(raw: str) -> int:
    """Read a caller's offset; anything negative or unparseable starts at the beginning."""
    try:
        return max(0, int(raw))
    except ValueError:
        return 0


def _entry(row: UserScriptDirectoryEntry) -> dict[str, object]:
    """One directory entry, in the shape every endpoint here returns it.

    `id` is the census page's identity, not the directory row's. The directory
    is rebuilt whole on every projection, so its row ids are renumbered on a
    schedule nobody outside this service can see; the page id is stable for as
    long as the page exists. A caller that stores one of these should store this
    one, which is why it is the only one disclosed.
    """
    return {
        "id": int(row.script_id) if row.script_id else 0,
        "wiki": row.wiki,
        "title": row.title,
        "owner": row.owner,
        "basename": row.basename,
        "tier": row.tier,
        "demand": int(row.demand),
        "instances": int(row.instances),
        "position": int(row.position),
    }


@v1_userscripts_bp.route("/v1/userscripts/wikis/")
def v1_userscripts_wikis() -> Response | tuple[Response, int]:
    """Every wiki the census has touched, with what it has so far.

    Served from the roster the census stored at the end of its last run, not
    rebuilt here: see `userscript_coverage.snapshot()` for why a request that
    aggregates these tables itself is a request the page does not survive. The
    payload is a validated public document, so a returning reader gets a 304
    rather than sixty kilobytes of unchanged sweep counts.
    """
    if security.read_rate_limited(request.remote_addr):
        return jsonify({"error": "rate limited, retry later"}), 429
    return common.public_json_response(coverage_index.snapshot(), max_age=300)


@v1_userscripts_bp.route("/v1/userscripts/directory/")
def v1_userscripts_directory() -> Response | tuple[Response, int]:
    """One tier of the directory: a single wiki's, or every wiki's at once.

    Omitting `wiki` asks for the whole census rather than one project, which is
    what an unqualified visit wants -- the directory covers 897 wikis holding
    entries, and no single one of them is the obvious place to start.

    The two are ranked by different columns because only one of them can be.
    `position` is a rank *within* a wiki, so every wiki has a row at position 1
    and ordering the union by it would interleave 897 unrelated ladders. Across
    wikis the order has to come from `demand` itself, with `wiki` and `title`
    breaking ties so that paging is stable rather than merely sorted.

    A cross-wiki row keeps its own `wiki`, so a caller can still follow any
    entry back to the project that publishes it; the same script name on two
    wikis stays two rows, because they are two scripts -- different code,
    different owner, different readers.
    """
    if security.read_rate_limited(request.remote_addr):
        return jsonify({"error": "rate limited, retry later"}), 429
    wiki = str(request.args.get("wiki") or "").strip()
    tier = str(request.args.get("tier") or directory.TIER_ACTIVE).strip()
    if tier not in TIERS:
        return jsonify({"error": f"tier must be one of {list(TIERS)}"}), 400
    owner = str(request.args.get("owner") or "").strip()
    limit, offset = _limit(request.args.get("limit", "")), _offset(request.args.get("offset", ""))
    with db.session_scope() as s:
        total, rows = directory_repository.page(s, tier=tier, wiki=wiki, owner=owner, window=(limit, offset))
        results = [_entry(row) for row in rows]
        # A cross-wiki read has no single coverage record to disclose, and
        # inventing one by merging 897 of them here would duplicate what the
        # caller already holds from `/v1/userscripts/wikis/`. Say nothing rather
        # than say something averaged.
        disclosed = coverage_index.coverage(s, wiki) if wiki else None
    return jsonify(
        {
            "wiki": wiki,
            "tier": tier,
            "count": len(results),
            "total": total,
            "limit": limit,
            "offset": offset,
            "results": results,
            "coverage": disclosed,
        }
    )


def _script_id(raw: str) -> int:
    """Read a caller's script id; anything unparseable or non-positive is absent."""
    try:
        return max(0, int(raw))
    except ValueError:
        return 0


@v1_userscripts_bp.route("/v1/userscripts/script/")
def v1_userscripts_script() -> Response | tuple[Response, int]:
    """One script, by identity or by title, with every page the collapse filed under it.

    The members are the point. An entry's instance count says a script was
    copied twelve times; the reviewer's next question is always *which twelve*,
    and whether each was filed because it is byte-identical or only because it
    shares a filename.
    """
    if security.read_rate_limited(request.remote_addr):
        return jsonify({"error": "rate limited, retry later"}), 429
    script_id = _script_id(str(request.args.get("id") or "").strip())
    wiki = str(request.args.get("wiki") or "").strip()
    title = str(request.args.get("title") or "").strip()
    if not script_id and not (wiki and title):
        return jsonify({"error": "id, or wiki and title, are required"}), 400
    with db.session_scope() as s:
        row, member = directory_repository.resolve(s, script_id, wiki, title)
        if row is None:
            if member is None:
                return jsonify({"error": "no such script in the directory"}), 404
            return jsonify(
                {
                    "error": "not an original",
                    "filedUnder": member.origin_title,
                    "filedUnderId": int(member.origin_id) if member.origin_id else 0,
                }
            ), 404
        wiki, title = row.wiki, row.title
        members = [
            {"id": int(member.script_id) if member.script_id else 0, "title": member.title, "relation": member.relation}
            for member in directory_repository.members(s, wiki, title)
        ]
        entry = _entry(row)
        disclosed = coverage_index.coverage(s, wiki)
    return jsonify({**entry, "members": members, "coverage": disclosed})

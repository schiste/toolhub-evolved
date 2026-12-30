# SPDX-License-Identifier: GPL-3.0-or-later
"""Regression cases for people and account payload selection."""

import sys
from pathlib import Path
from time import perf_counter

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from tools.check_people_payload import violations


def test_private_grants_and_evidence_are_rejected_quickly(tmp_path: Path) -> None:
    path = tmp_path / "user_repository.py"
    path.write_text("""def official_writes_enabled(s, uid):
    s.get(ToolhubToken, uid)
    s.scalar(select(ToolhubToken.access_token))

def claim_evidence(s):
    return sa.select(ToolRelationshipEvidence).options(
        load_only(ToolRelationshipEvidence.evidence_payload, raiseload=True))
""")
    start = perf_counter()
    assert violations(path) == [
        f"{path}:2 project ToolhubToken columns in official_writes_enabled",
        f"{path}:3 omit ToolhubToken.access_token from official_writes_enabled",
        f"{path}:7 omit ToolRelationshipEvidence.evidence_payload from claim_evidence",
    ]
    assert perf_counter() - start < 2


def test_projections_belong_to_their_own_model_and_query(tmp_path: Path) -> None:
    path = tmp_path / "account_directory.py"
    path.write_text("""def _person_links(s):
    select(Person, PersonIdentifier).options(load_only(Person.public_id, raiseload=True))
    select(Person).options(load_only(Person.id))
    select(Person)
    select(PersonIdentifier.value, Person.id)
    s.query(PersonIdentifier)
""")
    assert len(violations(path)) == 4


def test_ordered_profile_page_and_mutations(tmp_path: Path) -> None:
    path = tmp_path / "people_index.py"
    path.write_text("""def person_detail(s):
    select(Person).options(load_only(Person.public_id, raiseload=True))
    select(names.c.tool_name).order_by(names.c.tool_name).offset(start).limit(size)

def ensure_person(s):
    s.get(Person, key).canonical_key = value
""")
    assert violations(path) == []
    path.write_text("""def person_detail(s):
    rows = s.execute(select(names).order_by(names.c.tool_name))
    other.offset(start).limit(size)
    return list(rows)[start:stop]
""")
    assert violations(path) == [f"{path}:1 require an ordered SQL limit and offset for profile tools"]

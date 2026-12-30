# SPDX-License-Identifier: GPL-3.0-or-later
import pytest

from tools.check_payloads import violations


@pytest.mark.parametrize(
    "filename,source",
    [
        ("query.sql", "SELECT   * FROM tools"),
        ("query.py", "query = 'select DISTINCT t.* from tools t'"),
        ("workers.py", "def snapshot(s): return s.scalars(select(JobRun)).all()"),
        ("digest_repository.py", "def visible_editions(s): return s.scalars(select(DigestEdition)).all()"),
        ("v1_tools.py", "def detail(): return jsonify(row.__dict__)"),
        ("v1_tools.py", "def items(): return jsonify(items=s.scalars(query).all())"),
    ],
)
def test_rejects_excess_payload(tmp_path, filename, source):
    path = tmp_path / filename
    path.write_text(source)
    assert len(violations(path)) == 1


def test_accepts_count_and_explicit_fields(tmp_path):
    path = tmp_path / "v1_tools.py"
    path.write_text(
        "def detail(): return jsonify(name=row.tool_name, csrf=session.get('csrf'), count='SELECT count(*) FROM tools')"
    )
    assert violations(path) == []


def test_rejects_controller_model_alias(tmp_path):
    path = tmp_path / "v1_account.py"
    path.write_text("@bp.get('/account')\ndef read():\n    owner = session.get(User, uid)\n    return owner, 200")
    assert len(violations(path)) == 1

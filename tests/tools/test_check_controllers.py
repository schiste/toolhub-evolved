# SPDX-License-Identifier: GPL-3.0-or-later
"""Exercise controller rules without initializing Flask or the database."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from tools.check_controllers import violations


def test_nested_queries_and_session_aliases(tmp_path):
    path = tmp_path / "v1_orders.py"
    path.write_text("""from sqlalchemy import select as lookup
def route():
    def read(tx: Session):
        return tx.execute(lookup(Order))
    with db.session_scope() as connection:
        connection.add(Order())
        return read(connection)
""")
    assert len(violations(path)) == 3


def test_session_ownership_and_health_are_allowed(tmp_path):
    path = tmp_path / "v1.py"
    path.write_text("""def healthz():
    s.execute(text('SELECT 1'))
def route():
    with db.session_scope() as s:
        return orders.for_user(s, session.get('uid'))
""")
    assert not violations(path)


def test_repository_cannot_depend_on_routes_and_policy_cannot_depend_on_models(tmp_path):
    repository = tmp_path / "orders_repository.py"
    repository.write_text("from backend import v1_common\nfrom backend.models import Order\n")
    policy = tmp_path / "orders_policy.py"
    policy.write_text("from backend.models import Order\n")
    assert len(violations(repository)) == len(violations(policy)) == 1


def test_mapped_record_construction_belongs_in_repository(tmp_path):
    path = tmp_path / "v1_orders.py"
    path.write_text("from backend.models import Order as Row\ndef route(): return Row()\n")
    assert len(violations(path)) == 1


def test_provider_sdk_calls_and_relative_back_edges(tmp_path):
    path = tmp_path / "v1_orders.py"
    path.write_text("""import requests as network
from boto3 import client as create
def route():
    try: network.get('https://example.org')
    except network.RequestException: return create('s3')
""")
    assert len(violations(path)) == 2
    path = tmp_path / "orders_repository.py"
    path.write_text("from . import v1_orders\n")
    assert violations(path)

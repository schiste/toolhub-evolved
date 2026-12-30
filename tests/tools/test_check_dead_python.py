# SPDX-License-Identifier: GPL-3.0-or-later
"""Regression cases for module-level Python constants in the proxy."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from tools import check_dead_python


def findings(modules):
    sources = {Path("proxy", path): source.encode() for path, source in modules.items()}
    return sorted(check_dead_python.unused_constants(sources))


def test_homonyms_and_comments_do_not_rescue_dead_constants():
    assert findings(
        {
            "backend/unused.py": "# STATUS is obsolete\nSTATUS = 409\n",
            "backend/used.py": "STATUS = 202\n",
            "worker.py": "from backend import used\nprint(used.STATUS)\n",
        }
    ) == ["proxy/backend/unused.py:2: unused constant STATUS"]


def test_imports_aliases_local_reads_and_exports_are_live():
    assert not findings(
        {
            "backend/values.py": (
                "DIRECT = 1\nALIASED = 2\nREAD = 3\nEXPORTED = 4\n"
                "__all__ = ['EXPORTED']\n"
                "def current():\n    return READ\n"
            ),
            "worker.py": (
                "from backend.values import DIRECT as value\n"
                "import backend.values as settings\n"
                "print(value, settings.ALIASED)\n"
            ),
        }
    )


def test_nested_constants_are_out_of_scope():
    assert findings(
        {"worker.py": ("class Handler:\n    LEVEL = 2\ndef configure():\n    LOCAL = 3\nUNUSED: int = 5\n")}
    ) == ["proxy/worker.py:5: unused constant UNUSED"]


def test_dynamic_v1_providers_and_compatibility_aliases_are_kept():
    assert not findings(
        {
            "backend/v1.py": ("PUBLIC_IDENTITY_RESOLVER = Resolver()\nAUTHOR_NAME_PROVIDER = Provider()\n"),
            "backend/v1_tools.py": 'compat.value("PUBLIC_IDENTITY_RESOLVER")\n',
            "backend/facet_names.py": "PUBLIC_TO_STORAGE = legacy\n",
        }
    )


def test_namesake_in_consumer_is_not_a_reference():
    assert findings(
        {
            "backend/source.py": "MISSING = 0\n",
            "backend/other.py": "from backend import source\nMISSING = 1\nprint(source.load(), MISSING)\n",
        }
    ) == ["proxy/backend/source.py:1: unused constant MISSING"]


def test_prefix_and_comment_are_not_references():
    assert findings(
        {
            "backend/source.py": "LIMIT = 1\nLIMIT_TOTAL = 2\n",
            "worker.py": "from backend import source\n# source.LIMIT\nLIMIT = source.LIMIT_TOTAL\nprint(LIMIT)\n",
        }
    ) == ["proxy/backend/source.py:1: unused constant LIMIT"]


def test_dynamic_lookup_and_reads_after_hash_literals_are_preserved():
    assert not findings(
        {
            "backend/source.py": "LIMIT = 1\nMODE = 2\n",
            "worker.py": 'from backend import source\nprint("#", source.LIMIT, getattr(source, "MODE"))\n',
        }
    )


def test_multiline_and_relative_imports_are_live():
    assert not findings(
        {
            "backend/source.py": "LIMIT = 1\nEXTRA = 2\n",
            "backend/worker.py": (
                "from .source import (\n    LIMIT as size,\n)\n"
                "from backend import source as settings\n"
                "print(size, settings.EXTRA)\n"
            ),
        }
    )


def test_cli_checks_production_files_and_honors_test_callers(tmp_path):
    import subprocess

    proxy = tmp_path / "proxy"
    tests = tmp_path / "tests"
    proxy.mkdir()
    tests.mkdir()
    (proxy / "requirements.txt").write_text("", encoding="utf-8")
    (proxy / "settings.py").write_text("LIMIT = 10\n", encoding="utf-8")
    command = [sys.executable, check_dead_python.__file__]
    result = subprocess.run(command, cwd=tmp_path, capture_output=True, text=True)
    assert result.returncode == 1
    assert result.stdout.splitlines() == ["proxy/settings.py:1: unused constant LIMIT"]

    (tests / "test_settings.py").write_text("import settings\nassert settings.LIMIT == 10\n", encoding="utf-8")
    result = subprocess.run(command, cwd=tmp_path, capture_output=True, text=True, check=True)
    assert not result.stdout


def test_multiline_fstring_and_spaced_attribute_reads_are_live():
    assert not findings(
        {
            "backend/settings.py": "LIMIT = 1\nTIMEOUT = 2\n",
            "worker.py": 'from backend import settings as cfg\nprint(f"""{cfg.LIMIT}""", cfg . TIMEOUT)\n',
        }
    )


def test_private_helpers_need_a_runtime_caller_unless_registered(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    Path("proxy").mkdir()
    Path("tests").mkdir()
    Path("proxy/requirements.txt").write_text("", encoding="utf-8")
    Path("proxy/helpers.py").write_text(
        "def _unused(): pass\n@register\ndef _hook(): pass\ndef public(): pass\n", encoding="utf-8"
    )
    Path("tests/example.py").write_text("from helpers import _unused, _hook, public\n", encoding="utf-8")
    assert list(check_dead_python.check()) == ["proxy/helpers.py:1: test-only private function _unused"]
    Path("proxy/consumer.py").write_text("from helpers import _unused\n_unused()\n", encoding="utf-8")
    assert not list(check_dead_python.check())


def test_defer_optional_features_and_keep_quality_tools_out_of_production(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    Path("proxy").mkdir()
    Path("tools").mkdir()
    Path("tools/python-quality-requirements.txt").write_text("pytest-cov==6.0.0\n", encoding="utf-8")
    Path("proxy/requirements.txt").write_text("pytest_cov==6.0.0\n", encoding="utf-8")
    Path("proxy/worker.py").write_text(
        "import pytest_cov\ntry:\n    from backend import ldap_client\nexcept ImportError:\n    pass\n"
        "class Config:\n    import yaml\n    def load(self):\n        import ldap3\nConfig().load()\n",
        encoding="utf-8",
    )
    expected = [
        "proxy/worker.py:3: defer ldap_client until first use",
        "proxy/worker.py:7: defer yaml until first use",
        "proxy/requirements.txt:1: quality dependency in runtime requirements: pytest_cov",
    ]
    assert list(check_dead_python.check(dependencies_only=True)) == expected
    assert list(check_dead_python.check()) == expected


def test_environment_reads_are_confined_to_configuration():
    modules = {
        Path("proxy/backend/service.py"): b"import os as system\nsystem.environ['NAME']\nfrom os import getenv as read",
        Path("proxy/backend/config.py"): b"os.getenv('NAME')",
        Path("proxy/backend/task.py"): b"# os.environ\nos.getenv('NAME')",
    }
    assert list(check_dead_python.environment_reads(modules)) == [
        "proxy/backend/service.py:3: use backend.config",
        "proxy/backend/service.py:2: use backend.config",
        "proxy/backend/task.py:2: use backend.config",
    ]


def test_cli_cannot_copy_the_service_environment():
    sources = {
        Path("proxy/task.py"): b"env = {**os.environ}",
        Path("proxy/backend/job_config.py"): b"return_value = os.getenv('SETTING')",
        Path("tests/test_task.py"): b"os.getenv('SETTING')",
    }
    assert list(check_dead_python.environment_reads(sources)) == ["proxy/task.py:1: use backend.config"]


def test_ingress_gate_ignores_examples_and_protocol_adapters():
    sources = {
        Path("proxy/backend/v1_sample.py"): b"# request.get_json()\nrequest.get_json()",
        Path("proxy/backend/protocol.py"): b"request.get_json(force=True)",
        Path("proxy/backend/runtime.py"): b"run()  # type: ignore[call-arg]",
    }
    assert list(check_dead_python.unchecked_ingress(sources)) == [
        "proxy/backend/v1_sample.py:2: use the typed request body reader",
        "proxy/backend/runtime.py:1: replace suppressed type with narrowing",
    ]


def test_decoded_responses_require_narrowing_before_a_typed_return():
    sources = {
        Path("proxy/client.py"): b"def read() -> dict:\n    return reply.json()",
        Path("proxy/file.py"): b"def read() -> dict:\n    return json_boundary.decode(data)",
        Path("proxy/cache.py"): b"def read() -> object:\n    return cache_json.decode(data)",
        Path("proxy/model.py"): b"async def read() -> object:\n    return reply.json()",
        Path("proxy/token.py"): b"def read() -> Grant:\n    return parse_grant(reply.json())",
    }
    assert list(check_dead_python.unchecked_ingress(sources)) == [
        "proxy/client.py:2: validate decoded JSON or return untrusted object",
        "proxy/file.py:2: validate decoded JSON or return untrusted object",
    ]


def test_cache_readers_use_typed_decoders_including_aliased_imports():
    samples = {
        Path("proxy/backend/snapshot_cache.py"): b"import json as codec\ncodec.loads(raw)",
        Path("proxy/backend/toolhub.py"): b"from json import loads as parse\nparse(data)",
        Path("proxy/cache_prewarm.py"): b"json.loads(text)",
        Path("proxy/backend/catalog_read.py"): b"# json.loads(example)\nserializer.loads(data)",
        Path("proxy/backend/json_boundary.py"): b"json.loads(data)",
    }
    assert list(check_dead_python.unchecked_ingress(samples)) == [
        "proxy/backend/snapshot_cache.py:2: decode JSON with backend.json_boundary or backend.cache_json",
        "proxy/backend/toolhub.py:2: decode JSON with backend.json_boundary or backend.cache_json",
        "proxy/cache_prewarm.py:1: decode JSON with backend.json_boundary or backend.cache_json",
    ]


def test_new_jobs_and_modules_cannot_bypass_the_json_boundary():
    samples = {
        Path("proxy/new_job.py"): b"from json import load as parse\nparse(stream)",
        Path("proxy/backend/new_service.py"): b"import json as codec\ncodec.JSONDecoder().decode(text)",
        Path("proxy/worker.py"): b"from json import *\nloads(raw)",
        Path("proxy/consumer.py"): b"import json\njson.dumps(payload)\nother.loads(raw)",
        Path("tests/proxy/test_job.py"): b"json.loads(body)",
    }
    assert list(check_dead_python.unchecked_ingress(samples)) == [
        f"{name}:2: decode JSON with backend.json_boundary or backend.cache_json"
        for name in ("proxy/new_job.py", "proxy/backend/new_service.py", "proxy/worker.py")
    ]


def test_write_boundary_requires_typed_flags_and_handlers():
    samples = {
        Path("proxy/backend/v1_write.py"): b"from typing import Any as Value\nbool(data.get('deprecated'))\nbool(flag)",
        Path("proxy/backend/write_lifecycle.py"): b"payload: typing.Any = {}",
        Path("proxy/backend/v1_common.py"): b"bool(item['experimental'])\nbool(item.get('other'))",
        Path("proxy/backend/v1_facets.py"): b"bool(item.get('deprecated'))",
    }
    assert list(check_dead_python.unchecked_ingress(samples)) == [
        "proxy/backend/v1_write.py:2: parse the deprecated flag before writing",
        "proxy/backend/v1_common.py:1: parse the experimental flag before writing",
        "proxy/backend/v1_write.py:1: narrow dynamic data instead of using Any",
        "proxy/backend/write_lifecycle.py:1: narrow dynamic data instead of using Any",
    ]


def test_explicit_any_is_rejected_even_with_an_alias():
    sources = {
        Path("proxy/task.py"): b"from typing import Any as Value",
        Path("proxy/types.py"): b"import typing as t\nresult: t.Any",
        Path("proxy/text.py"): b"label = 'Any value'",
    }
    assert list(check_dead_python.unchecked_ingress(sources)) == [
        "proxy/task.py:1: narrow dynamic data instead of using Any",
        "proxy/types.py:2: narrow dynamic data instead of using Any",
    ]


def test_redundant_normalization_tracks_parsed_roots_and_repeated_fields():
    source = b"""def parse(text, row):
    data = tomllib.loads(text)
    if isinstance(data, dict):
        project = data.get('project')
    if isinstance(project, dict):
        check(project)
    a = _clean(row.get('name'), 64)
    b = _clean(row.get("name"), 64)
    c = _clean(row.get('name'), 255)
    data = external()
    if isinstance(data, dict):
        check(data)
    row = external()
    return _clean(row.get('name'), 64)
"""
    assert list(check_dead_python.redundant_normalization({Path("proxy/example.py"): source})) == [
        "proxy/example.py:3: tomllib.loads already returns a dict",
        "proxy/example.py:8: normalize row.name once (first at line 7)",
    ]


def test_redundant_normalization_is_local_to_runtime_functions_and_stable_rows():
    source = b"""def first(row):
    x = clean_int(row.get('count'))
    row['count'] = 1
    return clean_int(row.get('count'))

def second(row):
    return clean_int(row.get('count'))

def score(items):
    total = sum(_health_number(i.get('weight') or 0) for i in items)
    return total, [_health_number(i.get('weight') or 0) for i in items]
"""
    sources = {Path("tests/demo.py"): source, Path("proxy/demo.py"): source}
    assert list(check_dead_python.redundant_normalization(sources)) == [
        "proxy/demo.py:10: require a health component without a silent fallback",
        "proxy/demo.py:11: require a health component without a silent fallback",
    ]

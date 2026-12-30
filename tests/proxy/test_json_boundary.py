# SPDX-License-Identifier: GPL-3.0-or-later
"""Runtime JSON must keep its shape checks, error paths and privacy filtering."""

import json

import pytest

from backend import activity_privacy, canonical_tools, inference_enrichment, skill_discovery, v1_toolinfo, wiki_api


@pytest.mark.parametrize("value", ["NaN", "1e1000", "-Infinity"])
def test_non_finite_model_fields_and_toolinfo_are_rejected(value: str) -> None:
    raw = '{"name":"demo","score":' + value + "}"
    assert inference_enrichment.parse_json(raw) is None
    assert v1_toolinfo._toolinfo_body(raw) is None
    with pytest.raises(skill_discovery.SkillDiscoveryError):
        skill_discovery._json_scalar(raw, "metadata")


def test_invalid_numbers_never_reach_the_catalog(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(canonical_tools, "upsert_records", lambda *args, **kwargs: pytest.fail("unexpected write"))
    raw = b'{"name":"demo","title":"demo","score":NaN}'
    assert canonical_tools.ingest_payload("https://toolhub.wikimedia.org/api/tools/demo/", raw) == 0


def test_query_failure_keeps_json_error_and_original_encoding_handling() -> None:
    assert wiki_api.decode_query('{"query":{}}'.encode("utf-16"), ValueError) == {"query": {}}
    with pytest.raises(json.JSONDecodeError):
        wiki_api.decode_query(b'{"query":{"score":1e9999}}', ValueError)


def test_too_deep_or_oversized_numeric_input_cannot_escape_the_toolinfo_reader() -> None:
    for value in ("[" * 3000 + "]" * 3000, "9" * 5000):
        assert v1_toolinfo._toolinfo_body(value) is None


def test_redaction_still_strips_private_rows_in_legacy_non_finite_documents() -> None:
    raw = b'{"revisions":[{"content_type":"favorite","content_id":"secret"}],"weight":NaN}'
    filtered = activity_privacy.sanitize_overlay_payload(raw)
    assert b"secret" not in filtered
    assert json.loads(filtered)["revisions"] == []

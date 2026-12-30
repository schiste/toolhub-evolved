# SPDX-License-Identifier: GPL-3.0-or-later
"""Toolinfo matching must distinguish exact identity from discovery hints."""

from backend import toolinfo_control, toolinfo_discovery, v1_write


def test_proof_and_creation_require_the_exact_complete_name():
    name = "a" * 255
    for match in (toolinfo_control.matching_item, v1_write._matching_toolinfo_item):
        assert match({"name": name + "b"}, name) is None
        assert match({"name": 123}, "123") is None
        assert match({"name": "Ada"}, "ada") is None
        assert match("bad", "Ada") is None
        item = {"name": " Ada "}
        assert match([None] * 199 + [item], "Ada") is item
        assert match([None] * 200 + [item], "Ada") is None
    assert toolinfo_discovery._matching_record({"name": "Ada"}, "ada") == {"name": "Ada"}

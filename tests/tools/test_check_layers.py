# SPDX-License-Identifier: GPL-3.0-or-later
"""Exercises for runtime import graph construction."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from tools.check_layers import violations


def test_cycle_in_deferred_relative_import_and_handler(tmp_path):
    package = tmp_path / "service"
    package.mkdir()
    (package / "__init__.py").touch()
    (package / "a.py").write_text("def load():\n    from . import b\n")
    (package / "b.py").write_text("try: pass\nexcept ImportError:\n    import service.a\n")
    (error,) = violations(tmp_path)
    assert "a.py:2" in error and "b.py:3" in error


def test_type_only_back_edge_is_safe_but_else_branch_is_runtime(tmp_path):
    (tmp_path / "a.py").write_text("from b import read\n")
    module = tmp_path / "b.py"
    module.write_text("if typing.TYPE_CHECKING:\n    import a\n")
    assert not violations(tmp_path)
    module.write_text("if TYPE_CHECKING: pass\nelse: import a\n")
    assert violations(tmp_path)

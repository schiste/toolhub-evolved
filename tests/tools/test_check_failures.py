# SPDX-License-Identifier: GPL-3.0-or-later
"""Catch silent infrastructure failures and raw exception disclosures."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from tools.check_failures import violations


def test_silent_fallbacks_and_exception_disclosure(tmp_path):
    module = tmp_path / "v1_test.py"
    module.write_text("""def get():
    try: read()
    except SQLAlchemyError: return []
    except Exception as exc: return jsonify({"detail":str(exc)})
    except: pass
def load():
    try: read()
    except Exception as error: raise RuntimeError(str(error))
""")
    assert len(violations(module)) == 4


def test_known_absence_and_propagation_are_distinct(tmp_path):
    module = tmp_path / "reader.py"
    module.write_text("""def get():
    try: read()
    except FileNotFoundError: return None
    except SQLAlchemyError:
        report_failure("read")
        return []
    except Exception as exc:
        raise RuntimeError("unavailable") from exc
""")
    assert not violations(module)


def test_explicit_error_signals(tmp_path):
    module = tmp_path / "reader.py"
    module.write_text("""def get():
    try: read()
    except Exception: return {"errors": 1}
    except RequestException: return failure_payload(502), None
    except SQLAlchemyError: return UPSTREAM_UNREACHABLE
    except Exception: return {"errors": 0}
""")
    assert len(violations(module)) == 1

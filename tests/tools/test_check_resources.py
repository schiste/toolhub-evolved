# SPDX-License-Identifier: GPL-3.0-or-later
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from tools.check_resources import violations


def test_rejected_lifetimes(tmp_path):
    p = tmp_path / "tool_assets.py"
    p.write_text("""def refresh_tool():
    fd,path=tempfile.mkstemp()
    _store_file()
    _current_asset()
    return os.fdopen(fd)
def advisory_lock():
    connection=engine().connect()
    try: run()
    finally:
        release()
        connection.close()
def close_sessions():
    for http in sessions: http.close()
_EXECUTOR.submit(work)
""")
    assert len(violations(p)) == 6


def test_unowned_file_pool_and_stream(tmp_path):
    p = tmp_path / "example.py"
    p.write_text("""source = open(filename)
pool = requests.Session()
body = pool.get(url, stream=True)
""")
    assert len(violations(p)) == 3
    p.write_text("""with open(filename) as source, requests.Session() as pool:
    with pool.get(url, stream=True) as body:
        consume(source, body)
""")
    assert not violations(p)

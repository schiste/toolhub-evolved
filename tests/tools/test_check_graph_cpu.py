# SPDX-License-Identifier: GPL-3.0-or-later
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from tools.check_graph_cpu import violations


def test_repeated_work():
    issues = list(violations("""
def v1_home(): return common.public_json_response(data)
def v1_graph(): return common.public_json_response(data)
def _cosine(): return math.sqrt(total)
def _knn_edges():
    scored.sort()
    _cosine(a, b)
def _sparse_knn_edges(): return sorted(overlaps.items())
def _tool_names(): seen.append(value)
"""))
    assert [line for line, _ in issues] == list(range(2, 5)) + [6, 7, 8, 9]


def test_bounded_selection_and_final_edge_order():
    assert not list(violations("""
def v1_graph(): return common.prepared_json_response(data)
def _knn_edges():
    _cosine(a, b, na, nb)
    nsmallest(4, scores)
    return sorted(edge_map.items())
def _tool_names(): return list(dict.fromkeys(names))
"""))

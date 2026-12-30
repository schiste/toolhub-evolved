# SPDX-License-Identifier: GPL-3.0-or-later
from flask import Flask
import pytest
from backend import directory_query as query


def test_person_tool_pages_and_legacy_size():
    app = Flask(__name__)
    with app.test_request_context("/people?limit=2"):
        assert query.page_url(4, legacy_limit=True) == "/people?page_size=2&page=4"
        assert query.page_url(4, person_tools=True) == "/people?limit=2&tool_page=4"
        assert query.page_url(4) == "/people?limit=2&page=4"
        assert query.page_url(None) is None
        with pytest.raises(TypeError, match="person tool"):
            query.page_url(False, person_tools=True)
        with pytest.raises(TypeError, match="community"):
            query.page_url("2")
    with app.test_request_context("/people?limit=2&page_size=5"):
        assert query.page_url(4, legacy_limit=True) == "/people?page_size=5&page=4"

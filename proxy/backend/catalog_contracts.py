# SPDX-License-Identifier: GPL-3.0-or-later
"""Read limits and catalog paths shared by schema generation and query execution."""

from backend import paging

MAX_PAGE_SIZE = paging.MAX_PAGE_SIZE
MAX_PAGE_NUMBER = paging.MAX_PAGE_NUMBER
DEFAULT_PAGE_SIZE = 20
ARTIFACTS_PATH = "/v1/catalog/artifacts/"

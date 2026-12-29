# SPDX-License-Identifier: GPL-3.0-or-later
"""Safe loader for reviewed bundle headers, imported only by the parser."""

import yaml


def _yaml_values(loader: yaml.SafeLoader, node: yaml.MappingNode) -> dict:
    pairs = loader.construct_pairs(node, deep=True)
    if any(not isinstance(key, str) for key, _value in pairs) or len(dict(pairs)) != len(pairs):
        msg = "YAML keys must be unique strings"
        raise ValueError(msg)
    return dict(pairs)


class FrontmatterLoader(yaml.SafeLoader):
    """A safe YAML mapping with unambiguous JSON-compatible keys."""


FrontmatterLoader.add_constructor(yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG, _yaml_values)

# SPDX-License-Identifier: GPL-3.0-or-later
"""Compatibility access for dependencies historically patched on v1.

Tests and extensions have long replaced provider singletons on
``backend.v1``. Route blueprints use this narrow adapter so the aggregator is
not bound directly throughout the resource modules, while those integrations
keep their existing patch points until they can move to explicit dependency
wiring.
"""

from typing import Literal, overload

from backend import v1 as legacy_v1
from backend.author_claims import SignedToolinfoProvider, ToolforgeMaintainerProvider
from backend.public_identity import PublicIdentityResolver


@overload
def value(name: Literal["SIGNED_TOOLINFO_PROVIDER"]) -> SignedToolinfoProvider: ...
@overload
def value(name: Literal["TOOLFORGE_MAINTAINER_PROVIDER"]) -> ToolforgeMaintainerProvider: ...
@overload
def value(name: Literal["PUBLIC_IDENTITY_RESOLVER"]) -> PublicIdentityResolver: ...
@overload
def value(name: Literal["CLAIM_METHODS", "EVENT_TYPES"], default: set[str]) -> set[str]: ...
@overload
def value(name: str, default: object = None) -> object: ...
def value(name: str, default: object = None) -> object:
    """Read a legacy v1 dependency only when a request actually needs it."""
    return getattr(legacy_v1, name, default)

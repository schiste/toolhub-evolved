# SPDX-License-Identifier: GPL-3.0-or-later
"""Optional LDAP bindings. Import this module only when a directory operation runs."""

__all__ = ["Connection", "LDAPException", "Server", "escape_filter_chars"]

try:  # pragma: no cover - production uses ldap3; tests inject a lookup.
    from ldap3 import Connection, Server
    from ldap3.core.exceptions import LDAPException
    from ldap3.utils.conv import escape_filter_chars
except ImportError:  # pragma: no cover - local tests do not require ldap3.
    Connection = None
    Server = None
    escape_filter_chars = None

    class LDAPException(Exception):  # noqa: N818 - mirrors ldap3's public name
        """Fallback exception used when ldap3 is unavailable."""

# SPDX-License-Identifier: GPL-3.0-or-later
"""Optional LDAP bindings. Import this module only when a directory operation runs."""

__all__ = ["Connection", "LDAPException", "Server", "escape_filter_chars"]

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from collections.abc import Callable

    from ldap3 import Connection as _Connection
    from ldap3 import Server as _Server

    Connection: type[_Connection] | None
    Server: type[_Server] | None
    escape_filter_chars: Callable[[str], str] | None
    LDAPException: type[Exception]

try:  # pragma: no cover - production uses ldap3; tests inject a lookup.
    from ldap3 import Connection as _LdapConnection
    from ldap3 import Server as _LdapServer
    from ldap3.core.exceptions import LDAPException as _LdapError
    from ldap3.utils.conv import escape_filter_chars as _escape

    Connection = _LdapConnection
    Server = _LdapServer
    LDAPException = _LdapError
    escape_filter_chars = _escape
except ImportError:  # pragma: no cover - local tests do not require ldap3.
    Connection = None
    Server = None
    escape_filter_chars = None

    class _UnavailableError(Exception):
        """Fallback exception used when ldap3 is unavailable."""

    LDAPException = _UnavailableError

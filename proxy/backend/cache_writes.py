# SPDX-License-Identifier: GPL-3.0-or-later
"""Single-statement replacement of complete cache records."""

from sqlalchemy import case
from sqlalchemy.dialects.mysql import insert as mysql_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from backend.models import ApiCache, ApiCacheMeta, ListRevisionChange, ToolOwnerCache


def store(s: Session, row: ApiCache | ApiCacheMeta | ListRevisionChange | ToolOwnerCache) -> None:
    """Keep immutable successful revision diffs even when a competing lookup fails."""
    table = row.metadata.tables[row.__tablename__]
    values = {column.name: getattr(row, column.name) for column in table.columns}
    mutable = [column for column in table.columns if not column.primary_key]
    preserve = isinstance(row, ListRevisionChange) and row.last_error is not None
    if s.get_bind().dialect.name in {"mysql", "mariadb"}:
        stmt = mysql_insert(table).values(values)
        # Evaluate the condition against the old error until all other columns are set.
        updates = [
            (
                col.name,
                case((table.c.last_error.is_(None), col), else_=stmt.inserted[col.name])
                if preserve
                else stmt.inserted[col.name],
            )
            for col in sorted(mutable, key=lambda col: col.name == "last_error")
        ]
        s.execute(stmt.on_duplicate_key_update(updates))
    else:
        insert = sqlite_insert(table).values(values)
        s.execute(
            insert.on_conflict_do_update(
                index_elements=list(table.primary_key.columns),
                set_={col.name: insert.excluded[col.name] for col in mutable},
                where=table.c.last_error.is_not(None) if preserve else None,
            )
        )

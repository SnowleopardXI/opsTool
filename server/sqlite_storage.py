# code is far away from bugs with Hatsune Miku protecting
# With Miku's leek and song, bugs fade into silence.
#
# Miku Guardian in VsCode
#               39       39
#              ┏┓       ┏┓
#             ┏┛┻━━━━━━━┛┻┓
#         ♪━━━┫   ◕   ◕   ┣━━━♪
#             ┃     ▽     ┃
#             ┃  ネギ ミク ┃
#             ┗━┓       ┏━┛
#               ┃       ┗━━━━━┓
#               ┃  Sing Code  ┣━┓
#               ┃  Kill BUGs  ┏━┛
#               ┃  Build OK   ┃
#               ┗┓┓┏━━━━━━━┳┓┏┛
#                ┃┫┫       ┃┫┫
#                ┗┻┛       ┗┻┛
#
#         ♪ Miku Miku ni shite ageru ♪
"""SQLite adapter for the audit repository's SQL subset.

One connection per process, serialized acquisition and explicit transactions.
Disk work runs off the event loop; foreign keys and WAL are always enabled.
"""
from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import sqlite3

import asyncpg


def translate(sql: str) -> str:
    sql = re.sub(r"NOW\(\) - INTERVAL '7 days'", "strftime('%Y-%m-%d %H:%M:%f+00:00', 'now', '-7 days')", sql)
    sql = re.sub(r"NOW\(\)", "(strftime('%Y-%m-%d %H:%M:%f+00:00', 'now'))", sql)
    sql = re.sub(r"= ANY\((\$\d+)::(?:TEXT|BIGINT)\[\]\)", r"IN (SELECT value FROM json_each(\1))", sql)
    sql = re.sub(r"ARRAY\(\s*SELECT (.*?)\s+FROM (.*?)\)" ,
                 lambda m: "(SELECT json_group_array(value) FROM (SELECT " + m[1] + " AS value FROM " + m[2] + "))", sql, flags=re.S)
    sql = sql.replace("ARRAY[]::TEXT[]", "'[]'")
    sql = re.sub(r"::(?:JSONB|TEXT|BOOLEAN|BIGINT)(?:\[\])?", "", sql)
    sql = re.sub(r'\s+FOR UPDATE\b', '', sql)  # BEGIN IMMEDIATE holds the write lock.
    sql = sql.replace('BOOL_OR(', 'MAX(').replace(' ILIKE ', ' LIKE ')
    return re.sub(r"\$(\d+)", r":p\1", sql)


class SQLitePool:
    def __init__(self, connection):
        self.connection = connection
        self.lock = asyncio.Lock()

    @classmethod
    async def open(cls, path: Path):
        def connect():
            if sqlite3.sqlite_version_info < (3, 35, 0):
                raise RuntimeError("SQLite 3.35 or later is required.")
            path.parent.mkdir(parents=True, exist_ok=True)
            conn = sqlite3.connect(path, isolation_level=None, check_same_thread=False, timeout=30)
            try:
                conn.row_factory = sqlite3.Row
                conn.execute("SELECT json_array(1)").close()
                conn.execute('PRAGMA foreign_keys = ON').close()
                conn.execute('PRAGMA journal_mode = WAL').close()
                return conn
            except BaseException:
                conn.close()
                raise
        return cls(await asyncio.to_thread(connect))

    async def _run(self, fn):
        task = asyncio.create_task(asyncio.to_thread(fn))
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            await task
            raise

    @asynccontextmanager
    async def acquire(self):
        async with self.lock:
            yield _Connection(self)

    async def close(self):
        async with self.lock:
            await self._run(self.connection.close)

    async def fetch(self, sql, *args):
        async with self.acquire() as conn:
            return await conn.fetch(sql, *args)

    async def fetchrow(self, sql, *args):
        rows = await self.fetch(sql, *args)
        return rows[0] if rows else None

    async def fetchval(self, sql, *args):
        row = await self.fetchrow(sql, *args)
        return next(iter(row.values())) if row else None

    async def execute(self, sql, *args):
        async with self.acquire() as conn:
            return await conn.execute(sql, *args)


class _Connection(SQLitePool):
    def __init__(self, pool):
        self.connection = pool.connection
        self._run = pool._run

    @asynccontextmanager
    async def transaction(self):
        try:
            await self._run(lambda: self.connection.execute('BEGIN IMMEDIATE').close())
            yield self
            await self._run(lambda: self.connection.execute('COMMIT').close())
        except BaseException:
            if self.connection.in_transaction:
                await self._run(lambda: self.connection.execute('ROLLBACK').close())
            raise

    async def migrate(self, filename):
        # PostgreSQL legacy upgrades apply only to existing PostgreSQL databases.
        if filename in {'002_legacy_schema.sql', '004_legacy_group_backfill.sql'}:
            return
        if filename == '009_oss_permissions.sql':
            columns = {column['name'] for column in await self.fetch('PRAGMA table_info(maintain_tool_groups)')}
            for name in ('allow_oss_access', 'oss_read_only'):
                if name not in columns:
                    await self.execute(f'ALTER TABLE maintain_tool_groups ADD COLUMN {name} INTEGER NOT NULL DEFAULT 0')
            return
        if filename == '008_read_only_groups.sql':
            columns = await self.fetch('PRAGMA table_info(maintain_tool_groups)')
            if any(column['name'] == 'read_only' for column in columns):
                return
        if filename == '007_split_remote_permissions.sql':
            columns = await self.fetch('PRAGMA table_info(maintain_tool_groups)')
            if any(column['name'] == 'allow_file_access' for column in columns):
                return
        if filename == '006_navigation_permission.sql':
            columns = await self.fetch('PRAGMA table_info(maintain_tool_groups)')
            if any(column['name'] == 'navigation_only' for column in columns):
                return
        sql = (Path(__file__).parent / 'sql' / 'sqlite' / filename).read_text()
        for statement in sql.split(';'):
            if statement.strip():
                await self.execute(statement)

    async def fetch(self, sql, *args):
        # SQLite does not support UPDATE inside a CTE. Keep refresh and lookup atomic.
        if 'WITH active_session AS' in sql:
            async with self.transaction():
                user_id = await self.fetchval('''
                    UPDATE maintain_tool_sessions SET last_seen_at = NOW()
                    WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > NOW()
                    AND user_id IN (SELECT id FROM maintain_tool_users WHERE enabled = TRUE AND provisioned = TRUE)
                    RETURNING user_id''', *args)
                if user_id is None:
                    return []
                select = sql[sql.index('        SELECT', sql.index('RETURNING sessions.user_id')):]
                select = select.replace('JOIN active_session ON active_session.user_id = users.id', 'WHERE users.id = $1')
                return await self.fetch(select, user_id)
        return await self._query(sql, args, True)

    async def execute(self, sql, *args):
        return await self._query(sql, args, False)

    async def executemany(self, sql, args):
        for values in args:
            await self.execute(sql, *values)

    async def _query(self, sql, args, fetch):
        def run():
            params = {}
            for i, value in enumerate(args, 1):
                if isinstance(value, datetime):
                    value = value.astimezone(timezone.utc).isoformat(sep=' ')
                elif isinstance(value, list):
                    value = json.dumps(value)
                params[f'p{i}'] = value
            try:
                cursor = self.connection.execute(translate(sql), params)
                rows = cursor.fetchall() if cursor.description else []
                count = cursor.rowcount
                cursor.close()
            except sqlite3.IntegrityError as exc:
                if 'UNIQUE constraint' in str(exc):
                    raise asyncpg.UniqueViolationError(str(exc)) from exc
                if 'FOREIGN KEY constraint' in str(exc):
                    raise asyncpg.ForeignKeyViolationError(str(exc)) from exc
                raise
            if not fetch:
                return f"{sql.strip().split()[0].upper()} {max(count, 0)}"
            result = []
            for row in rows:
                record = dict(row)
                for key, value in record.items():
                    if value is not None and key in {'sites', 'remote_access_sites', 'file_access_sites', 'navigation_sites', 'oss_access_sites', 'oss_read_only_sites', 'group_ids', 'variable_names'}:
                        record[key] = json.loads(value)
                    elif value is not None and key.endswith('_at'):
                        record[key] = datetime.fromisoformat(value)
                    elif value is not None and key in {'success', 'client_disconnected'}:
                        record[key] = bool(value)
                result.append(record)
            return result
        return await self._run(run)

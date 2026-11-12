"""
# code is far away from bugs with Hatsune Miku protecting
# With Miku's leek and song, bugs fade into silence.

Miku Guardian in VsCode
              39       39
             ┏┓       ┏┓
            ┏┛┻━━━━━━━┛┻┓
        ♪━━━┫   ◕   ◕   ┣━━━♪
            ┃     ▽     ┃
            ┃  ネギ ミク ┃
            ┗━┓       ┏━┛
              ┃       ┗━━━━━┓
              ┃  Sing Code  ┣━┓
              ┃  Kill BUGs  ┏━┛
              ┃  Build OK   ┃
              ┗┓┓┏━━━━━━━┳┓┏┛
               ┃┫┫       ┃┫┫
               ┗┻┛       ┗┻┛

        ♪ Miku Miku ni shite ageru ♪
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Optional, Union

import asyncpg
import httpx

from . import config_store
from .sqlite_storage import SQLitePool
from .operation_logging import log_operation

AD_AUTH_URL_ENV = "MAINTAIN_TOOL_AD_AUTH_URL"
AD_USER_URL_ENV = "MAINTAIN_TOOL_AD_USER_URL"
AD_VERIFY_SSL_ENV = "MAINTAIN_TOOL_AD_VERIFY_SSL"
AD_AUTH_TIMEOUT_ENV = "MAINTAIN_TOOL_AD_AUTH_TIMEOUT_SECONDS"
SESSION_TTL_ENV = "MAINTAIN_TOOL_SESSION_TTL_HOURS"
SESSION_COOKIE_ENV = "MAINTAIN_TOOL_SESSION_COOKIE"
SESSION_COOKIE_SECURE_ENV = "MAINTAIN_TOOL_SESSION_COOKIE_SECURE"
DEFAULT_AD_AUTH_URL = "https://ad-dc-1.lab/auth/token"
DEFAULT_AD_USER_URL = "https://ad-dc-1.lab/auth/getaduser/"
DEFAULT_SESSION_COOKIE = "maintain_tool_session"
LOCAL_DOMAIN = "local"
PBKDF2_ITERATIONS = 600_000
PASSWORD_DKLEN = 32
SQL_DIR = Path(__file__).resolve().parent / "sql"


class AuthenticationServiceError(RuntimeError):
    pass


class DirectoryUserNotFoundError(LookupError):
    pass


class UserAlreadyExistsError(ValueError):
    pass


class GroupAlreadyExistsError(ValueError):
    pass


class GroupInUseError(ValueError):
    pass


@dataclass(frozen=True)
class AuditUser:
    id: int
    ad_domain: str
    username: str
    display_name: str
    is_dev: bool
    is_local_admin: bool
    all_sites: bool
    sites: frozenset[str]
    remote_access_all_sites: bool
    remote_access_sites: frozenset[str]

    read_only: bool = False
    file_access_all_sites: bool = False
    file_access_sites: frozenset[str] = frozenset()
    navigation_all_sites: bool = False
    navigation_sites: frozenset[str] = frozenset()
    oss_access_all_sites: bool = False
    oss_access_sites: frozenset[str] = frozenset()
    oss_read_only_all_sites: bool = False
    oss_read_only_sites: frozenset[str] = frozenset()

    def can_oss_access(self, site: str) -> bool:
        return self.can_access_site(site) and (
            self.is_dev or self.is_local_admin or self.oss_access_all_sites
            or site.casefold() in self.oss_access_sites
        )

    def can_oss_write(self, site: str) -> bool:
        if self.is_dev or self.is_local_admin:
            return True
        return (self.can_oss_access(site) and not self.is_read_only
                and not self.oss_read_only_all_sites
                and site.casefold() not in self.oss_read_only_sites)

    def can_navigate_site(self, site: str) -> bool:
        return self.can_access_site(site) or self.navigation_all_sites or site.casefold() in self.navigation_sites

    def can_access_site(self, site: str) -> bool:
        return self.is_dev or self.is_local_admin or self.all_sites or site.casefold() in self.sites

    @property
    def is_read_only(self) -> bool:
        return self.read_only and not (self.is_dev or self.is_local_admin)

    def can_execute(self, site: str) -> bool:
        return self.can_access_site(site) and not self.is_read_only

    def can_file_access(self, site: str) -> bool:
        return self.can_access_site(site) and (self.is_dev or self.is_local_admin or self.file_access_all_sites or site.casefold() in self.file_access_sites)

    def can_remote_access(self, site: str) -> bool:
        return not self.is_read_only and (self.is_dev or self.is_local_admin or self.remote_access_all_sites or site.casefold() in self.remote_access_sites)


@dataclass
class AuditTarget:
    resource_type: Optional[str] = None
    site: Optional[str] = None
    vm: Optional[str] = None
    service: Optional[str] = None
    target_action: Optional[str] = None
    file_path: Optional[str] = None
    secondary_file_path: Optional[str] = None
    target_user_id: Optional[int] = None
    target_domain: Optional[str] = None
    target_username: Optional[str] = None
    connection_id: Optional[str] = None
    variable_names: Optional[list[str]] = None
    exit_code: Optional[int] = None
    client_disconnected: Optional[bool] = None
    ssh_user: Optional[str] = None
    ssh_host: Optional[str] = None
    ssh_port: Optional[int] = None


_pool: Optional[Union[asyncpg.Pool, SQLitePool]] = None


def _env_bool(name: str, default: bool) -> bool:
    value = os.getenv(name)
    if value is None:
        return default
    normalized = value.strip().lower()
    if normalized in {"1", "true", "yes", "on"}:
        return True
    if normalized in {"0", "false", "no", "off"}:
        return False
    raise RuntimeError(f"{name} must be a boolean value.")


def _env_int(name: str, default: int, minimum: int) -> int:
    value = os.getenv(name)
    if value is None:
        return default
    try:
        parsed = int(value)
    except ValueError as exc:
        raise RuntimeError(f"{name} must be an integer.") from exc
    if parsed < minimum:
        raise RuntimeError(f"{name} must be at least {minimum}.")
    return parsed


def _env_float(name: str, default: float, minimum: float) -> float:
    value = os.getenv(name)
    if value is None:
        return default
    try:
        parsed = float(value)
    except ValueError as exc:
        raise RuntimeError(f"{name} must be a number.") from exc
    if parsed < minimum:
        raise RuntimeError(f"{name} must be at least {minimum}.")
    return parsed


def session_cookie_name() -> str:
    return os.getenv(SESSION_COOKIE_ENV, DEFAULT_SESSION_COOKIE).strip() or DEFAULT_SESSION_COOKIE


def session_cookie_secure() -> bool:
    return _env_bool(SESSION_COOKIE_SECURE_ENV, False)


def session_ttl_seconds() -> int:
    return _env_int(SESSION_TTL_ENV, 12, 1) * 60 * 60


def _require_pool() -> Union[asyncpg.Pool, SQLitePool]:
    if _pool is None:
        raise RuntimeError("Audit storage is not initialized.")
    return _pool


def _hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256",
        password.encode("utf-8"),
        salt,
        PBKDF2_ITERATIONS,
        dklen=PASSWORD_DKLEN,
    )
    return f"pbkdf2_sha256${PBKDF2_ITERATIONS}${salt.hex()}${digest.hex()}"


def _verify_password(password: str, stored_hash: str) -> bool:
    try:
        algorithm, iterations, salt_hex, digest_hex = stored_hash.split("$", 3)
        if algorithm != "pbkdf2_sha256":
            return False
        digest = hashlib.pbkdf2_hmac(
            "sha256",
            password.encode("utf-8"),
            bytes.fromhex(salt_hex),
            int(iterations),
            dklen=len(bytes.fromhex(digest_hex)),
        )
    except (TypeError, ValueError):
        return False
    return secrets.compare_digest(digest.hex(), digest_hex)


def _validate_bootstrap_password(password: str) -> None:
    if len(password) < 8 or password in {"change-me", "replace-with-a-strong-password"}:
        raise RuntimeError(
            "local_admin.password must be replaced with a password of at least 8 characters "
            "before the first startup."
        )


def _load_sql(filename: str) -> str:
    path = SQL_DIR / filename
    sql = path.read_text(encoding="utf-8").strip()
    if not sql:
        raise RuntimeError(f"SQL file is empty: {path}")
    return sql


async def _execute_sql_files(connection: asyncpg.Connection, *filenames: str) -> None:
    for filename in filenames:
        if isinstance(connection, SQLitePool):
            await connection.migrate(filename)
        else:
            await connection.execute(_load_sql(filename))


async def initialize() -> None:
    global _pool

    backend = os.getenv("MAINTAIN_TOOL_DB_BACKEND", "postgres").strip().lower()
    if backend not in {"postgres", "sqlite"}:
        raise RuntimeError("MAINTAIN_TOOL_DB_BACKEND must be postgres or sqlite.")
    if backend == "sqlite":
        sqlite = config_store.load_sqlite_config()
        local_admin = sqlite.local_admin
        path = Path(sqlite.path)
        if not path.is_absolute():
            path = config_store.ROOT_DIR / path
        pool = await SQLitePool.open(path)
    else:
        postgres = config_store.load_postgres_config()
        local_admin = postgres.local_admin
        pool = await asyncpg.create_pool(
            host=postgres.host,
            port=postgres.port,
            database=postgres.database,
            user=postgres.user,
            password=postgres.password,
            ssl=postgres.ssl,
            min_size=postgres.min_pool_size,
            max_size=postgres.max_pool_size,
            command_timeout=postgres.command_timeout_seconds,
        )
    try:
        async with pool.acquire() as connection:
            async with connection.transaction():
                await _execute_sql_files(
                    connection,
                    "001_tables.sql",
                    "002_legacy_schema.sql",
                    "003_indexes.sql",
                    "006_navigation_permission.sql",
                    "007_split_remote_permissions.sql",
                    "008_read_only_groups.sql",
                    "009_oss_permissions.sql",
                    "010_announcements.sql",
                )
                existing_admin = await connection.fetchrow(
                    """
                    SELECT id, password_hash
                    FROM maintain_tool_users
                    WHERE is_local_admin = TRUE
                    ORDER BY id
                    LIMIT 1
                    """
                )
                if existing_admin is None:
                    _validate_bootstrap_password(local_admin.password)
                    password_hash = await asyncio.to_thread(_hash_password, local_admin.password)
                    bootstrap_admin_id = await connection.fetchval(
                        """
                        INSERT INTO maintain_tool_users (
                            ad_domain,
                            username,
                            ad_domain_key,
                            username_key,
                            display_name,
                            is_dev,
                            is_local_admin,
                            enabled,
                            provisioned,
                            password_hash,
                            last_login_at
                        )
                        VALUES ($1, $2, $3, $4, $5, TRUE, TRUE, TRUE, TRUE, $6, NULL)
                        ON CONFLICT (ad_domain_key, username_key)
                        DO UPDATE SET
                            display_name = CASE
                                WHEN maintain_tool_users.display_name = '' THEN EXCLUDED.display_name
                                ELSE maintain_tool_users.display_name
                            END,
                            is_dev = TRUE,
                            is_local_admin = TRUE,
                            enabled = TRUE,
                            provisioned = TRUE,
                            password_hash = EXCLUDED.password_hash,
                            updated_at = NOW()
                        RETURNING id
                        """,
                        LOCAL_DOMAIN,
                        local_admin.username,
                        LOCAL_DOMAIN,
                        local_admin.username.casefold(),
                        local_admin.display_name,
                        password_hash,
                    )
                    await connection.execute(
                        """
                        UPDATE maintain_tool_sessions
                        SET revoked_at = NOW()
                        WHERE user_id = $1
                          AND revoked_at IS NULL
                        """,
                        bootstrap_admin_id,
                    )
                else:
                    password_hash = existing_admin["password_hash"]
                    if not isinstance(password_hash, str) or not password_hash:
                        _validate_bootstrap_password(local_admin.password)
                        password_hash = await asyncio.to_thread(_hash_password, local_admin.password)
                    await connection.execute(
                        """
                        UPDATE maintain_tool_users
                        SET is_dev = TRUE,
                            enabled = TRUE,
                            provisioned = TRUE,
                            password_hash = $2,
                            updated_at = NOW()
                        WHERE id = $1
                        """,
                        existing_admin["id"],
                        password_hash,
                    )
                await _execute_sql_files(
                    connection,
                    "004_legacy_group_backfill.sql",
                    "005_user_action_variable_values.sql",
                )
    except Exception:
        await pool.close()
        raise

    _pool = pool


async def close() -> None:
    global _pool
    if _pool is not None:
        await _pool.close()
        _pool = None


async def list_announcements(user_id: int, *, unread_only: bool = False) -> list[dict[str, Any]]:
    records = await _require_pool().fetch(
        """
        SELECT announcements.id, announcements.title, announcements.body,
               announcements.author_name, announcements.created_at, reads.read_at
        FROM maintain_tool_announcements AS announcements
        LEFT JOIN maintain_tool_announcement_reads AS reads
          ON reads.announcement_id = announcements.id AND reads.user_id = $1
        WHERE ($2 = FALSE OR reads.read_at IS NULL)
        ORDER BY announcements.created_at, announcements.id
        """,
        user_id, unread_only,
    )
    return [dict(record) for record in records]


async def create_announcement(user: AuditUser, title: str, body: str) -> dict[str, Any]:
    async with _require_pool().acquire() as connection:
        async with connection.transaction():
            record = await connection.fetchrow(
                """
                INSERT INTO maintain_tool_announcements (title, body, author_id, author_name)
                VALUES ($1, $2, $3, $4)
                RETURNING id, title, body, author_name, created_at
                """,
                title, body, user.id, user.display_name or user.username,
            )
            # The author has already read the content they just published.
            read_at = await connection.fetchval(
                """
                INSERT INTO maintain_tool_announcement_reads (announcement_id, user_id)
                VALUES ($1, $2) RETURNING read_at
                """,
                record["id"], user.id,
            )
    return {**dict(record), "read_at": read_at}


async def read_announcement(user_id: int, announcement_id: int) -> Optional[datetime]:
    return await _require_pool().fetchval(
        """
        INSERT INTO maintain_tool_announcement_reads (announcement_id, user_id)
        SELECT id, $2 FROM maintain_tool_announcements WHERE id = $1
        ON CONFLICT (announcement_id, user_id)
        DO UPDATE SET read_at = maintain_tool_announcement_reads.read_at
        RETURNING read_at
        """,
        announcement_id, user_id,
    )


async def list_user_action_variable_values(user_id: int) -> list[dict[str, Any]]:
    records = await _require_pool().fetch(
        """
        SELECT site, vm, service, target_action, variables
        FROM maintain_tool_user_action_variable_values
        WHERE user_id = $1
        ORDER BY site, vm, service, target_action
        """,
        user_id,
    )
    return [
        {
            "site": record["site"],
            "vm": record["vm"],
            "service": record["service"],
            "action": record["target_action"],
            "variables": {
                str(key): str(value)
                for key, value in json.loads(record["variables"]).items()
            },
        }
        for record in records
    ]


async def save_user_action_variable_values(
    user_id: int,
    site: str,
    vm: str,
    service: str,
    action: str,
    variables: dict[str, str],
) -> None:
    await _require_pool().execute(
        """
        INSERT INTO maintain_tool_user_action_variable_values (
            user_id, site, vm, service, target_action, variables, updated_at
        )
        VALUES ($1, $2, $3, $4, $5, $6::JSONB, NOW())
        ON CONFLICT (user_id, site, vm, service, target_action)
        DO UPDATE SET variables = EXCLUDED.variables,
                      updated_at = NOW()
        """,
        user_id,
        site,
        vm,
        service,
        action,
        json.dumps(variables, ensure_ascii=False),
    )


def _ad_http_options() -> dict[str, object]:
    cfg = config_store.load_ad_config()
    verify = cfg.verify_ssl
    timeout = cfg.timeout_seconds
    # env var overrides for backwards compatibility
    if os.getenv(AD_VERIFY_SSL_ENV) is not None:
        verify = _env_bool(AD_VERIFY_SSL_ENV, True)
    if os.getenv(AD_AUTH_TIMEOUT_ENV) is not None:
        timeout = _env_float(AD_AUTH_TIMEOUT_ENV, 10.0, 0.1)
    return {
        "verify": verify,
        "timeout": timeout,
        "follow_redirects": False,
    }


async def authenticate_with_ad(ad_domain: str, username: str, password: str) -> bool:
    cfg = config_store.load_ad_config()
    url = (os.getenv(AD_AUTH_URL_ENV) or cfg.auth_url).strip()
    if not url:
        raise RuntimeError(f"{AD_AUTH_URL_ENV} must not be empty.")

    try:
        async with httpx.AsyncClient(**_ad_http_options()) as client:
            response = await client.post(
                url,
                data={
                    "dc": ad_domain,
                    "name": username,
                    "pwd": password,
                    "action": "auth",
                },
                headers={"Accept": "text/plain"},
            )
    except httpx.RequestError as exc:
        raise AuthenticationServiceError("The AD authentication service is unavailable.") from exc

    if response.status_code in {401, 403}:
        return False
    if response.status_code < 200 or response.status_code >= 300:
        raise AuthenticationServiceError(
            f"The AD authentication service returned HTTP {response.status_code}."
        )
    return bool(response.text.strip())


async def get_ad_user_profile(ad_domain: str, username: str) -> dict[str, str]:
    cfg = config_store.load_ad_config()
    url = (os.getenv(AD_USER_URL_ENV) or cfg.user_url).strip()
    if not url:
        raise RuntimeError(f"{AD_USER_URL_ENV} must not be empty.")

    try:
        async with httpx.AsyncClient(**_ad_http_options()) as client:
            response = await client.get(
                url,
                params={"dc": ad_domain, "name": username},
                headers={"Accept": "application/json"},
            )
    except httpx.RequestError as exc:
        raise AuthenticationServiceError("The AD user directory service is unavailable.") from exc

    if response.status_code == 404:
        raise DirectoryUserNotFoundError(f"AD user '{ad_domain}\\{username}' was not found.")
    if response.status_code < 200 or response.status_code >= 300:
        raise AuthenticationServiceError(
            f"The AD user directory service returned HTTP {response.status_code}."
        )
    try:
        payload = response.json()
    except ValueError as exc:
        raise AuthenticationServiceError("The AD user directory service returned invalid JSON.") from exc
    if not isinstance(payload, dict) or not str(payload.get("sAMAccountName") or "").strip():
        raise DirectoryUserNotFoundError(f"AD user '{ad_domain}\\{username}' was not found.")

    return {
        "sAMAccountName": str(payload.get("sAMAccountName") or "").strip(),
        "displayName": str(payload.get("displayName") or "").strip(),
        "department": str(payload.get("department") or "").strip(),
        "company": str(payload.get("company") or "").strip(),
        "mail": str(payload.get("mail") or "").strip(),
        "mailNickname": str(payload.get("mailNickname") or "").strip(),
        "dc": str(payload.get("dc") or ad_domain).strip(),
    }


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


_AUTH_USER_COLUMNS = """
    users.id,
    users.ad_domain,
    users.username,
    users.display_name,
    users.is_dev,
    users.is_local_admin,
    COALESCE((
        SELECT BOOL_OR(groups.all_sites AND groups.allow_oss_access)
        FROM maintain_tool_user_groups AS memberships
        JOIN maintain_tool_groups AS groups ON groups.id = memberships.group_id
        WHERE memberships.user_id = users.id AND groups.navigation_only = FALSE
    ), FALSE) AS oss_access_all_sites,
    COALESCE(ARRAY(
        SELECT DISTINCT sites.site_key
        FROM maintain_tool_user_groups AS memberships
        JOIN maintain_tool_groups AS groups ON groups.id = memberships.group_id
        JOIN maintain_tool_group_sites AS sites ON sites.group_id = groups.id
        WHERE memberships.user_id = users.id AND groups.navigation_only = FALSE
          AND groups.allow_oss_access = TRUE
        ORDER BY sites.site_key
    ), ARRAY[]::TEXT[]) AS oss_access_sites,
    COALESCE((
        SELECT BOOL_OR(groups.all_sites AND groups.allow_oss_access AND groups.oss_read_only)
        FROM maintain_tool_user_groups AS memberships
        JOIN maintain_tool_groups AS groups ON groups.id = memberships.group_id
        WHERE memberships.user_id = users.id AND groups.navigation_only = FALSE
    ), FALSE) AS oss_read_only_all_sites,
    COALESCE(ARRAY(
        SELECT DISTINCT sites.site_key
        FROM maintain_tool_user_groups AS memberships
        JOIN maintain_tool_groups AS groups ON groups.id = memberships.group_id
        JOIN maintain_tool_group_sites AS sites ON sites.group_id = groups.id
        WHERE memberships.user_id = users.id AND groups.navigation_only = FALSE
          AND groups.allow_oss_access = TRUE AND groups.oss_read_only = TRUE
        ORDER BY sites.site_key
    ), ARRAY[]::TEXT[]) AS oss_read_only_sites,
    COALESCE((
        SELECT BOOL_OR(groups.read_only)
        FROM maintain_tool_user_groups AS memberships
        JOIN maintain_tool_groups AS groups ON groups.id = memberships.group_id
        WHERE memberships.user_id = users.id
    ), FALSE) AS read_only,
    COALESCE((
        SELECT BOOL_OR(groups.all_sites)
        FROM maintain_tool_user_groups AS memberships
        JOIN maintain_tool_groups AS groups ON groups.id = memberships.group_id
        WHERE memberships.user_id = users.id AND groups.navigation_only = FALSE
    ), FALSE) AS all_sites,
    COALESCE(ARRAY(
        SELECT DISTINCT sites.site_key
        FROM maintain_tool_user_groups AS memberships
        JOIN maintain_tool_groups AS groups ON groups.id = memberships.group_id
        JOIN maintain_tool_group_sites AS sites ON sites.group_id = groups.id
        WHERE memberships.user_id = users.id AND groups.navigation_only = FALSE
        ORDER BY sites.site_key
    ), ARRAY[]::TEXT[]) AS sites,
    COALESCE((
        SELECT BOOL_OR(groups.all_sites AND groups.allow_remote_access)
        FROM maintain_tool_user_groups AS memberships
        JOIN maintain_tool_groups AS groups ON groups.id = memberships.group_id
        WHERE memberships.user_id = users.id AND groups.navigation_only = FALSE
    ), FALSE) AS remote_access_all_sites,
    COALESCE(ARRAY(
        SELECT DISTINCT sites.site_key
        FROM maintain_tool_user_groups AS memberships
        JOIN maintain_tool_groups AS groups ON groups.id = memberships.group_id
        JOIN maintain_tool_group_sites AS sites ON sites.group_id = groups.id
        WHERE memberships.user_id = users.id AND groups.navigation_only = FALSE
          AND groups.allow_remote_access = TRUE
        ORDER BY sites.site_key
    ), ARRAY[]::TEXT[]) AS remote_access_sites,
    COALESCE((
        SELECT BOOL_OR(groups.all_sites AND groups.allow_file_access)
        FROM maintain_tool_user_groups AS memberships
        JOIN maintain_tool_groups AS groups ON groups.id = memberships.group_id
        WHERE memberships.user_id = users.id AND groups.navigation_only = FALSE
    ), FALSE) AS file_access_all_sites,
    COALESCE(ARRAY(
        SELECT DISTINCT sites.site_key
        FROM maintain_tool_user_groups AS memberships
        JOIN maintain_tool_groups AS groups ON groups.id = memberships.group_id
        JOIN maintain_tool_group_sites AS sites ON sites.group_id = groups.id
        WHERE memberships.user_id = users.id AND groups.navigation_only = FALSE
          AND groups.allow_file_access = TRUE
        ORDER BY sites.site_key
    ), ARRAY[]::TEXT[]) AS file_access_sites,
    COALESCE((
        SELECT BOOL_OR(groups.all_sites)
        FROM maintain_tool_user_groups AS memberships
        JOIN maintain_tool_groups AS groups ON groups.id = memberships.group_id
        WHERE memberships.user_id = users.id AND groups.navigation_only = TRUE
    ), FALSE) AS navigation_all_sites,
    COALESCE(ARRAY(
        SELECT DISTINCT sites.site_key
        FROM maintain_tool_user_groups AS memberships
        JOIN maintain_tool_groups AS groups ON groups.id = memberships.group_id
        JOIN maintain_tool_group_sites AS sites ON sites.group_id = groups.id
        WHERE memberships.user_id = users.id AND groups.navigation_only = TRUE
        ORDER BY sites.site_key
    ), ARRAY[]::TEXT[]) AS navigation_sites
"""


def _user_from_record(record: asyncpg.Record) -> AuditUser:
    return AuditUser(
        id=int(record["id"]),
        ad_domain=str(record["ad_domain"]),
        username=str(record["username"]),
        display_name=str(record["display_name"]),
        is_dev=bool(record["is_dev"]),
        is_local_admin=bool(record["is_local_admin"]),
        all_sites=bool(record["all_sites"]),
        sites=frozenset(str(site).casefold() for site in record["sites"]),
        remote_access_all_sites=bool(record["remote_access_all_sites"]),
        remote_access_sites=frozenset(str(site).casefold() for site in record["remote_access_sites"]),
        read_only=bool(record["read_only"]),
        file_access_all_sites=bool(record["file_access_all_sites"]),
        file_access_sites=frozenset(str(site).casefold() for site in record["file_access_sites"]),
        navigation_all_sites=bool(record["navigation_all_sites"]),
        navigation_sites=frozenset(str(site).casefold() for site in record["navigation_sites"]),
        oss_access_all_sites=bool(record["oss_access_all_sites"]),
        oss_access_sites=frozenset(str(site).casefold() for site in record["oss_access_sites"]),
        oss_read_only_all_sites=bool(record["oss_read_only_all_sites"]),
        oss_read_only_sites=frozenset(str(site).casefold() for site in record["oss_read_only_sites"]),
    )


async def authenticate_user(ad_domain: str, username: str, password: str) -> Optional[AuditUser]:
    record = await _require_pool().fetchrow(
        f"""
        SELECT
            {_AUTH_USER_COLUMNS},
            users.password_hash
        FROM maintain_tool_users AS users
        WHERE users.ad_domain_key = $1
          AND users.username_key = $2
          AND users.enabled = TRUE
          AND users.provisioned = TRUE
        """,
        ad_domain.casefold(),
        username.casefold(),
    )
    if record is None:
        return None

    if ad_domain.casefold() == LOCAL_DOMAIN:
        password_hash = record["password_hash"]
        if not isinstance(password_hash, str):
            return None
        authenticated = await asyncio.to_thread(_verify_password, password, password_hash)
    else:
        authenticated = await authenticate_with_ad(ad_domain, username, password)
    return _user_from_record(record) if authenticated else None


async def create_session(user: AuditUser) -> tuple[AuditUser, str]:
    pool = _require_pool()
    token = secrets.token_urlsafe(48)
    expires_at = datetime.now(timezone.utc) + timedelta(seconds=session_ttl_seconds())

    async with pool.acquire() as connection:
        async with connection.transaction():
            user_id = await connection.fetchval(
                """
                UPDATE maintain_tool_users
                SET last_login_at = NOW(),
                    updated_at = NOW()
                WHERE id = $1
                  AND enabled = TRUE
                  AND provisioned = TRUE
                RETURNING id
                """,
                user.id,
            )
            if user_id is None:
                raise RuntimeError("The authenticated user is no longer enabled.")

            await connection.execute(
                """
                INSERT INTO maintain_tool_sessions (user_id, token_hash, expires_at)
                VALUES ($1, $2, $3)
                """,
                user.id,
                _token_hash(token),
                expires_at,
            )
            user_record = await connection.fetchrow(
                f"""
                SELECT {_AUTH_USER_COLUMNS}
                FROM maintain_tool_users AS users
                WHERE users.id = $1
                """,
                user_id,
            )
            await connection.execute(
                """
                DELETE FROM maintain_tool_sessions
                WHERE expires_at < NOW()
                   OR (revoked_at IS NOT NULL AND revoked_at < NOW() - INTERVAL '7 days')
                """
            )

    return _user_from_record(user_record), token


async def get_session_user(token: Optional[str]) -> Optional[AuditUser]:
    if not token:
        return None

    record = await _require_pool().fetchrow(
        f"""
        WITH active_session AS (
            UPDATE maintain_tool_sessions AS sessions
            SET last_seen_at = NOW()
            FROM maintain_tool_users AS session_users
            WHERE sessions.user_id = session_users.id
              AND sessions.token_hash = $1
              AND sessions.revoked_at IS NULL
              AND sessions.expires_at > NOW()
              AND session_users.enabled = TRUE
              AND session_users.provisioned = TRUE
            RETURNING sessions.user_id
        )
        SELECT {_AUTH_USER_COLUMNS}
        FROM maintain_tool_users AS users
        JOIN active_session ON active_session.user_id = users.id
        """,
        _token_hash(token),
    )
    return _user_from_record(record) if record is not None else None


async def revoke_session(token: Optional[str]) -> None:
    if not token:
        return
    await _require_pool().execute(
        """
        UPDATE maintain_tool_sessions
        SET revoked_at = NOW()
        WHERE token_hash = $1
          AND revoked_at IS NULL
        """,
        _token_hash(token),
    )


def _managed_user_from_record(record: asyncpg.Record) -> dict[str, Any]:
    return {
        "id": int(record["id"]),
        "dc": str(record["ad_domain"]),
        "name": str(record["username"]),
        "display_name": str(record["display_name"]),
        "department": str(record["department"]),
        "company": str(record["company"]),
        "mail": str(record["mail"]),
        "mail_nickname": str(record["mail_nickname"]),
        "is_dev": bool(record["is_dev"]),
        "is_local_admin": bool(record["is_local_admin"]),
        "enabled": bool(record["enabled"]),
        "provisioned": bool(record["provisioned"]),
        "group_ids": [int(group_id) for group_id in record["group_ids"]],
        "created_at": record["created_at"],
        "updated_at": record["updated_at"],
        "last_login_at": record["last_login_at"],
    }


_MANAGED_USER_COLUMNS = """
    id,
    ad_domain,
    username,
    display_name,
    department,
    company,
    mail,
    mail_nickname,
    is_dev,
    is_local_admin,
    enabled,
    provisioned,
    ARRAY(
        SELECT memberships.group_id
        FROM maintain_tool_user_groups AS memberships
        WHERE memberships.user_id = maintain_tool_users.id
        ORDER BY memberships.group_id
    ) AS group_ids,
    created_at,
    updated_at,
    last_login_at
"""


async def list_users() -> list[dict[str, Any]]:
    records = await _require_pool().fetch(
        f"""
        SELECT {_MANAGED_USER_COLUMNS}
        FROM maintain_tool_users
        ORDER BY is_local_admin DESC, ad_domain_key, username_key
        """
    )
    return [_managed_user_from_record(record) for record in records]


async def get_user(user_id: int) -> Optional[dict[str, Any]]:
    record = await _require_pool().fetchrow(
        f"""
        SELECT {_MANAGED_USER_COLUMNS}
        FROM maintain_tool_users
        WHERE id = $1
        """,
        user_id,
    )
    return _managed_user_from_record(record) if record is not None else None


async def _replace_user_groups(
    connection: asyncpg.Connection,
    user_id: int,
    group_ids: list[int],
) -> None:
    normalized_ids = sorted(set(group_ids))
    if not normalized_ids:
        raise ValueError("Every user must belong to at least one group.")
    existing_ids = await connection.fetch(
        """
        SELECT id
        FROM maintain_tool_groups
        WHERE id = ANY($1::BIGINT[])
        """,
        normalized_ids,
    )
    if len(existing_ids) != len(normalized_ids):
        raise ValueError("One or more selected groups do not exist.")
    await connection.execute(
        "DELETE FROM maintain_tool_user_groups WHERE user_id = $1",
        user_id,
    )
    await connection.executemany(
        """
        INSERT INTO maintain_tool_user_groups (user_id, group_id)
        VALUES ($1, $2)
        """,
        [(user_id, group_id) for group_id in normalized_ids],
    )


async def create_ad_user(profile: dict[str, str], is_dev: bool, group_ids: list[int]) -> dict[str, Any]:
    ad_domain = profile["dc"].strip()
    username = profile["sAMAccountName"].strip()
    if not ad_domain or not username:
        raise ValueError("AD domain and username are required.")
    if ad_domain.casefold() == LOCAL_DOMAIN:
        raise ValueError("The local domain is reserved for the bootstrap administrator.")

    pool = _require_pool()
    try:
        async with pool.acquire() as connection:
            async with connection.transaction():
                user_id = await connection.fetchval(
                    """
                    INSERT INTO maintain_tool_users (
                        ad_domain,
                        username,
                        ad_domain_key,
                        username_key,
                        display_name,
                        department,
                        company,
                        mail,
                        mail_nickname,
                        is_dev,
                        is_local_admin,
                        enabled,
                        provisioned,
                        last_login_at
                    )
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, FALSE, TRUE, TRUE, NULL)
                    RETURNING id
                    """,
                    ad_domain,
                    username,
                    ad_domain.casefold(),
                    username.casefold(),
                    profile.get("displayName", ""),
                    profile.get("department", ""),
                    profile.get("company", ""),
                    profile.get("mail", ""),
                    profile.get("mailNickname", ""),
                    is_dev,
                )
                await _replace_user_groups(connection, int(user_id), group_ids)
                record = await connection.fetchrow(
                    f"""
                    SELECT {_MANAGED_USER_COLUMNS}
                    FROM maintain_tool_users
                    WHERE id = $1
                    """,
                    user_id,
                )
    except asyncpg.UniqueViolationError as exc:
        raise UserAlreadyExistsError(f"User '{ad_domain}\\{username}' already exists.") from exc
    if record is None:
        raise RuntimeError("Failed to create the AD user.")
    return _managed_user_from_record(record)


async def update_user(
    user_id: int,
    *,
    is_dev: Optional[bool],
    enabled: Optional[bool],
    password: Optional[str],
    group_ids: Optional[list[int]],
) -> Optional[dict[str, Any]]:
    pool = _require_pool()
    async with pool.acquire() as connection:
        async with connection.transaction():
            current = await connection.fetchrow(
                """
                SELECT id, is_local_admin, is_dev, enabled
                FROM maintain_tool_users
                WHERE id = $1
                FOR UPDATE
                """,
                user_id,
            )
            if current is None:
                return None

            is_local_admin = bool(current["is_local_admin"])
            if is_local_admin and (is_dev is False or enabled is False):
                raise ValueError("The local administrator must remain enabled with dev permission.")
            if not is_local_admin and password is not None:
                raise ValueError("Passwords can only be changed for the local administrator.")
            password_hash = await asyncio.to_thread(_hash_password, password) if password is not None else None
            permission_changed = is_dev is not None and is_dev != bool(current["is_dev"])
            disabled_now = enabled is False and bool(current["enabled"])
            groups_changed = group_ids is not None
            if group_ids is not None:
                await _replace_user_groups(connection, user_id, group_ids)
            record = await connection.fetchrow(
                f"""
                UPDATE maintain_tool_users
                SET is_dev = CASE
                        WHEN is_local_admin THEN TRUE
                        ELSE COALESCE($2::BOOLEAN, is_dev)
                    END,
                    enabled = CASE
                        WHEN is_local_admin THEN TRUE
                        ELSE COALESCE($3::BOOLEAN, enabled)
                    END,
                    password_hash = COALESCE($4::TEXT, password_hash),
                    updated_at = NOW()
                WHERE id = $1
                RETURNING {_MANAGED_USER_COLUMNS}
                """,
                user_id,
                is_dev,
                enabled,
                password_hash,
            )
            if permission_changed or disabled_now or password_hash is not None or groups_changed:
                await connection.execute(
                    """
                    UPDATE maintain_tool_sessions
                    SET revoked_at = NOW()
                    WHERE user_id = $1
                      AND revoked_at IS NULL
                    """,
                    user_id,
                )
    return _managed_user_from_record(record) if record is not None else None


async def refresh_ad_user(user_id: int) -> Optional[dict[str, Any]]:
    current = await _require_pool().fetchrow(
        """
        SELECT ad_domain, username, is_local_admin
        FROM maintain_tool_users
        WHERE id = $1
        """,
        user_id,
    )
    if current is None:
        return None
    if bool(current["is_local_admin"]):
        raise ValueError("The local administrator does not have an AD profile.")

    profile = await get_ad_user_profile(str(current["ad_domain"]), str(current["username"]))
    record = await _require_pool().fetchrow(
        f"""
        UPDATE maintain_tool_users
        SET ad_domain = $2,
            username = $3,
            ad_domain_key = $4,
            username_key = $5,
            display_name = $6,
            department = $7,
            company = $8,
            mail = $9,
            mail_nickname = $10,
            provisioned = TRUE,
            updated_at = NOW()
        WHERE id = $1
        RETURNING {_MANAGED_USER_COLUMNS}
        """,
        user_id,
        profile["dc"],
        profile["sAMAccountName"],
        profile["dc"].casefold(),
        profile["sAMAccountName"].casefold(),
        profile["displayName"],
        profile["department"],
        profile["company"],
        profile["mail"],
        profile["mailNickname"],
    )
    return _managed_user_from_record(record) if record is not None else None


async def delete_user(user_id: int) -> bool:
    record = await _require_pool().fetchrow(
        """
        DELETE FROM maintain_tool_users
        WHERE id = $1
          AND is_local_admin = FALSE
        RETURNING id
        """,
        user_id,
    )
    return record is not None


_GROUP_COLUMNS = """
    groups.id,
    groups.name,
    groups.all_sites,
    groups.allow_remote_access,
    groups.allow_file_access,
    groups.allow_oss_access,
    groups.oss_read_only,
    groups.read_only,
    groups.navigation_only,
    ARRAY(
        SELECT sites.site
        FROM maintain_tool_group_sites AS sites
        WHERE sites.group_id = groups.id
        ORDER BY sites.site_key
    ) AS sites,
    (
        SELECT COUNT(*)
        FROM maintain_tool_user_groups AS memberships
        WHERE memberships.group_id = groups.id
    ) AS user_count,
    groups.created_at,
    groups.updated_at
"""


def _group_from_record(record: asyncpg.Record) -> dict[str, Any]:
    return {
        "id": int(record["id"]),
        "name": str(record["name"]),
        "all_sites": bool(record["all_sites"]),
        "sites": [str(site) for site in record["sites"]],
        "allow_remote_access": bool(record["allow_remote_access"]),
        "allow_file_access": bool(record["allow_file_access"]),
        "allow_oss_access": bool(record["allow_oss_access"]),
        "oss_read_only": bool(record["oss_read_only"]),
        "read_only": bool(record["read_only"]),
        "navigation_only": bool(record["navigation_only"]),
        "user_count": int(record["user_count"]),
        "created_at": record["created_at"],
        "updated_at": record["updated_at"],
    }


def _normalize_group_sites(sites: list[str], all_sites: bool) -> list[str]:
    if all_sites:
        return []
    normalized: dict[str, str] = {}
    for value in sites:
        site = value.strip()
        if not site:
            continue
        normalized.setdefault(site.casefold(), site)
    if not normalized:
        raise ValueError("A group must select at least one site or enable all sites.")
    return sorted(normalized.values(), key=str.casefold)


async def rename_site_references(site: str, new_site: str) -> None:
    old_key = site.casefold()
    new_key = new_site.casefold()
    pool = _require_pool()
    async with pool.acquire() as connection:
        async with connection.transaction():
            if old_key != new_key:
                await connection.execute(
                    "DELETE FROM maintain_tool_group_sites WHERE site_key = $1",
                    new_key,
                )
            await connection.execute(
                """
                UPDATE maintain_tool_group_sites
                SET site = $2,
                    site_key = $3
                WHERE site_key = $1
                """,
                old_key,
                new_site,
                new_key,
            )
            if old_key != new_key:
                await connection.execute(
                    "DELETE FROM maintain_tool_user_action_variable_values WHERE LOWER(site) = $1",
                    new_key,
                )
            await connection.execute(
                """
                UPDATE maintain_tool_user_action_variable_values
                SET site = $2
                WHERE LOWER(site) = $1
                """,
                old_key,
                new_site,
            )


async def delete_site_references(site: str) -> None:
    site_key = site.casefold()
    pool = _require_pool()
    async with pool.acquire() as connection:
        async with connection.transaction():
            await connection.execute(
                "DELETE FROM maintain_tool_group_sites WHERE site_key = $1",
                site_key,
            )
            await connection.execute(
                "DELETE FROM maintain_tool_user_action_variable_values WHERE LOWER(site) = $1",
                site_key,
            )


async def delete_vm_references(site: str, vm_names: list[str]) -> None:
    if not vm_names:
        return
    await _require_pool().execute(
        """
        DELETE FROM maintain_tool_user_action_variable_values
        WHERE LOWER(site) = $1
          AND vm = ANY($2::TEXT[])
        """,
        site.casefold(),
        vm_names,
    )


async def delete_config_resource_references(
    site: str,
    vm_names: list[str],
    services: list[tuple[str, str]],
    actions: list[tuple[str, str, str]],
) -> None:
    """Delete references removed by a whole-site configuration replacement atomically."""
    if not vm_names and not services and not actions:
        return
    site_key = site.casefold()
    pool = _require_pool()
    async with pool.acquire() as connection:
        async with connection.transaction():
            if vm_names:
                await connection.execute(
                    """
                    DELETE FROM maintain_tool_user_action_variable_values
                    WHERE LOWER(site) = $1
                      AND vm = ANY($2::TEXT[])
                    """,
                    site_key,
                    vm_names,
                )
            if services:
                await connection.executemany(
                    """
                    DELETE FROM maintain_tool_user_action_variable_values
                    WHERE LOWER(site) = $1 AND vm = $2 AND service = $3
                    """,
                    [(site_key, vm, service) for vm, service in services],
                )
            if actions:
                await connection.executemany(
                    """
                    DELETE FROM maintain_tool_user_action_variable_values
                    WHERE LOWER(site) = $1 AND vm = $2 AND service = $3 AND target_action = $4
                    """,
                    [(site_key, vm, service, action) for vm, service, action in actions],
                )


async def rename_vm_references(site: str, vm: str, new_vm: str) -> None:
    pool = _require_pool()
    async with pool.acquire() as connection:
        async with connection.transaction():
            if vm != new_vm:
                await connection.execute(
                    """
                    DELETE FROM maintain_tool_user_action_variable_values
                    WHERE LOWER(site) = $1 AND vm = $2
                    """,
                    site.casefold(),
                    new_vm,
                )
            await connection.execute(
                """
                UPDATE maintain_tool_user_action_variable_values
                SET vm = $3
                WHERE LOWER(site) = $1 AND vm = $2
                """,
                site.casefold(),
                vm,
                new_vm,
            )


async def rename_service_references(site: str, vm: str, service: str, new_service: str) -> None:
    pool = _require_pool()
    async with pool.acquire() as connection:
        async with connection.transaction():
            if service != new_service:
                await connection.execute(
                    """
                    DELETE FROM maintain_tool_user_action_variable_values
                    WHERE LOWER(site) = $1 AND vm = $2 AND service = $3
                    """,
                    site.casefold(),
                    vm,
                    new_service,
                )
            await connection.execute(
                """
                UPDATE maintain_tool_user_action_variable_values
                SET service = $4
                WHERE LOWER(site) = $1 AND vm = $2 AND service = $3
                """,
                site.casefold(),
                vm,
                service,
                new_service,
            )


async def delete_service_references(site: str, vm: str, service: str) -> None:
    await _require_pool().execute(
        """
        DELETE FROM maintain_tool_user_action_variable_values
        WHERE LOWER(site) = $1 AND vm = $2 AND service = $3
        """,
        site.casefold(),
        vm,
        service,
    )


async def rename_action_references(site: str, vm: str, service: str, action: str, new_action: str) -> None:
    pool = _require_pool()
    async with pool.acquire() as connection:
        async with connection.transaction():
            if action != new_action:
                await connection.execute(
                    """
                    DELETE FROM maintain_tool_user_action_variable_values
                    WHERE LOWER(site) = $1 AND vm = $2 AND service = $3 AND target_action = $4
                    """,
                    site.casefold(),
                    vm,
                    service,
                    new_action,
                )
            await connection.execute(
                """
                UPDATE maintain_tool_user_action_variable_values
                SET target_action = $5
                WHERE LOWER(site) = $1 AND vm = $2 AND service = $3 AND target_action = $4
                """,
                site.casefold(),
                vm,
                service,
                action,
                new_action,
            )


async def delete_action_references(site: str, vm: str, service: str, action: str) -> None:
    await _require_pool().execute(
        """
        DELETE FROM maintain_tool_user_action_variable_values
        WHERE LOWER(site) = $1 AND vm = $2 AND service = $3 AND target_action = $4
        """,
        site.casefold(),
        vm,
        service,
        action,
    )


async def _replace_group_sites(
    connection: asyncpg.Connection,
    group_id: int,
    sites: list[str],
) -> None:
    await connection.execute(
        "DELETE FROM maintain_tool_group_sites WHERE group_id = $1",
        group_id,
    )
    if sites:
        await connection.executemany(
            """
            INSERT INTO maintain_tool_group_sites (group_id, site, site_key)
            VALUES ($1, $2, $3)
            """,
            [(group_id, site, site.casefold()) for site in sites],
        )


async def list_groups() -> list[dict[str, Any]]:
    records = await _require_pool().fetch(
        f"""
        SELECT {_GROUP_COLUMNS}
        FROM maintain_tool_groups AS groups
        ORDER BY groups.name_key
        """
    )
    return [_group_from_record(record) for record in records]


async def create_group(
    *,
    name: str,
    all_sites: bool,
    sites: list[str],
    allow_remote_access: bool,
    navigation_only: bool = False,
    allow_file_access: bool = False,
    read_only: bool = False,
    allow_oss_access: bool = False,
    oss_read_only: bool = False,
) -> dict[str, Any]:
    normalized_name = name.strip()
    if not normalized_name:
        raise ValueError("Group name is required.")
    normalized_sites = _normalize_group_sites(sites, all_sites)
    pool = _require_pool()
    try:
        async with pool.acquire() as connection:
            async with connection.transaction():
                group_id = await connection.fetchval(
                    """
                    INSERT INTO maintain_tool_groups (
                        name,
                        name_key,
                        all_sites,
                        allow_remote_access, navigation_only, allow_file_access, read_only,
                        allow_oss_access, oss_read_only
                    )
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
                    RETURNING id
                    """,
                    normalized_name,
                    normalized_name.casefold(),
                    all_sites,
                    allow_remote_access and not navigation_only,
                    navigation_only,
                    allow_file_access and not navigation_only,
                    read_only,
                    allow_oss_access and not navigation_only,
                    oss_read_only and allow_oss_access and not navigation_only,
                )
                await _replace_group_sites(connection, int(group_id), normalized_sites)
                record = await connection.fetchrow(
                    f"""
                    SELECT {_GROUP_COLUMNS}
                    FROM maintain_tool_groups AS groups
                    WHERE groups.id = $1
                    """,
                    group_id,
                )
    except asyncpg.UniqueViolationError as exc:
        raise GroupAlreadyExistsError(f"Group '{normalized_name}' already exists.") from exc
    if record is None:
        raise RuntimeError("Failed to create the group.")
    return _group_from_record(record)


async def update_group(
    group_id: int,
    *,
    name: str,
    all_sites: bool,
    sites: list[str],
    allow_remote_access: bool,
    navigation_only: bool = False,
    allow_file_access: bool = False,
    read_only: bool = False,
    allow_oss_access: bool = False,
    oss_read_only: bool = False,
) -> Optional[dict[str, Any]]:
    normalized_name = name.strip()
    if not normalized_name:
        raise ValueError("Group name is required.")
    normalized_sites = _normalize_group_sites(sites, all_sites)
    pool = _require_pool()
    try:
        async with pool.acquire() as connection:
            async with connection.transaction():
                updated_id = await connection.fetchval(
                    """
                    UPDATE maintain_tool_groups
                    SET name = $2,
                        name_key = $3,
                        all_sites = $4,
                        allow_remote_access = $5,
                        navigation_only = $6,
                        allow_file_access = $7,
                        read_only = $8,
                        allow_oss_access = $9,
                        oss_read_only = $10,
                        updated_at = NOW()
                    WHERE id = $1
                    RETURNING id
                    """,
                    group_id,
                    normalized_name,
                    normalized_name.casefold(),
                    all_sites,
                    allow_remote_access and not navigation_only,
                    navigation_only,
                    allow_file_access and not navigation_only,
                    read_only,
                    allow_oss_access and not navigation_only,
                    oss_read_only and allow_oss_access and not navigation_only,
                )
                if updated_id is None:
                    return None
                await _replace_group_sites(connection, group_id, normalized_sites)
                record = await connection.fetchrow(
                    f"""
                    SELECT {_GROUP_COLUMNS}
                    FROM maintain_tool_groups AS groups
                    WHERE groups.id = $1
                    """,
                    group_id,
                )
    except asyncpg.UniqueViolationError as exc:
        raise GroupAlreadyExistsError(f"Group '{normalized_name}' already exists.") from exc
    return _group_from_record(record) if record is not None else None


async def delete_group(group_id: int) -> bool:
    try:
        result = await _require_pool().execute(
            "DELETE FROM maintain_tool_groups WHERE id = $1",
            group_id,
        )
    except asyncpg.ForeignKeyViolationError as exc:
        raise GroupInUseError("Remove all users from this group before deleting it.") from exc
    return result == "DELETE 1"


async def record_operation(
    *,
    started_at: Optional[datetime] = None,
    user: Optional[AuditUser],
    method: Optional[str],
    path: str,
    route: Optional[str] = None,
    status_code: int,
    success: bool,
    client_ip: Optional[str],
    duration_ms: Optional[int] = None,
    target: Optional[AuditTarget] = None,
    error_message: Optional[str] = None,
    ad_domain: Optional[str] = None,
    username: Optional[str] = None,
) -> None:
    actor_domain = user.ad_domain if user is not None else ad_domain
    actor_username = user.username if user is not None else username
    audit_target = target or AuditTarget()
    operation_started_at = started_at or datetime.now(timezone.utc)
    if operation_started_at.tzinfo is None:
        operation_started_at = operation_started_at.replace(tzinfo=timezone.utc)

    log_operation(
        started_at=operation_started_at,
        user=user,
        method=method,
        path=path,
        route=route,
        status_code=status_code,
        success=success,
        client_ip=client_ip,
        duration_ms=duration_ms,
        target=audit_target,
        error_message=error_message,
        ad_domain=ad_domain,
        username=username,
    )

    await _require_pool().execute(
        """
        INSERT INTO maintain_tool_operation_logs (
            user_id,
            ad_domain,
            username,
            method,
            path,
            route,
            resource_type,
            site,
            vm,
            service,
            target_action,
            file_path,
            secondary_file_path,
            target_user_id,
            target_domain,
            target_username,
            connection_id,
            variable_names,
            exit_code,
            client_disconnected,
            status_code,
            success,
            client_ip,
            duration_ms,
            error_message,
            created_at
        )
        VALUES (
            $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
            $11, $12, $13, $14, $15, $16, $17, $18, $19, $20,
            $21, $22, $23, $24, $25, $26
        )
        """,
        user.id if user is not None else None,
        actor_domain,
        actor_username,
        method[:20] if method else None,
        path[:2000],
        route[:2000] if route else None,
        audit_target.resource_type[:100] if audit_target.resource_type else None,
        audit_target.site[:500] if audit_target.site else None,
        audit_target.vm[:500] if audit_target.vm else None,
        audit_target.service[:500] if audit_target.service else None,
        audit_target.target_action[:500] if audit_target.target_action else None,
        audit_target.file_path[:4000] if audit_target.file_path else None,
        audit_target.secondary_file_path[:4000] if audit_target.secondary_file_path else None,
        audit_target.target_user_id,
        audit_target.target_domain[:128] if audit_target.target_domain else None,
        audit_target.target_username[:256] if audit_target.target_username else None,
        audit_target.connection_id[:500] if audit_target.connection_id else None,
        audit_target.variable_names or [],
        audit_target.exit_code,
        audit_target.client_disconnected,
        status_code,
        success,
        client_ip[:255] if client_ip else None,
        duration_ms,
        error_message[:2000] if error_message else None,
        operation_started_at,
    )


async def list_operations(
    *,
    limit: int,
    offset: int,
    ad_domain: Optional[str],
    username: Optional[str],
    file_path: Optional[str],
    resource_type: Optional[str],
) -> list[dict[str, Any]]:
    records = await _require_pool().fetch(
        """
        SELECT
            id,
            user_id,
            ad_domain,
            username,
            method,
            path,
            route,
            resource_type,
            site,
            vm,
            service,
            target_action,
            file_path,
            secondary_file_path,
            target_user_id,
            target_domain,
            target_username,
            connection_id,
            variable_names,
            exit_code,
            client_disconnected,
            status_code,
            success,
            client_ip,
            duration_ms,
            error_message,
            created_at
        FROM maintain_tool_operation_logs
        WHERE ($3::TEXT IS NULL OR ad_domain ILIKE '%' || $3 || '%')
          AND ($4::TEXT IS NULL OR username ILIKE '%' || $4 || '%')
          AND ($5::TEXT IS NULL OR file_path ILIKE '%' || $5 || '%')
          AND ($6::TEXT IS NULL OR resource_type = $6)
        ORDER BY created_at DESC, id DESC
        LIMIT $1 OFFSET $2
        """,
        limit,
        offset,
        ad_domain,
        username,
        file_path,
        resource_type,
    )
    return [dict(record) for record in records]

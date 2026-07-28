from __future__ import annotations

import asyncio
import hashlib
import os
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

import asyncpg
import httpx

from . import config_store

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


class AuthenticationServiceError(RuntimeError):
    pass


class DirectoryUserNotFoundError(LookupError):
    pass


class UserAlreadyExistsError(ValueError):
    pass


@dataclass(frozen=True)
class AuditUser:
    id: int
    ad_domain: str
    username: str
    display_name: str
    is_dev: bool
    is_local_admin: bool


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


_pool: Optional[asyncpg.Pool] = None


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


def _require_pool() -> asyncpg.Pool:
    if _pool is None:
        raise RuntimeError("PostgreSQL audit storage is not initialized.")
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
            "PostgreSQL local_admin.password must be replaced with a password of at least 8 characters "
            "before the first startup."
        )


async def initialize() -> None:
    global _pool

    postgres = config_store.load_postgres_config()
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
                await connection.execute(
                """
                CREATE TABLE IF NOT EXISTS maintain_tool_users (
                    id BIGSERIAL PRIMARY KEY,
                    ad_domain TEXT NOT NULL,
                    username TEXT NOT NULL,
                    ad_domain_key TEXT NOT NULL,
                    username_key TEXT NOT NULL,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    last_login_at TIMESTAMPTZ,
                    UNIQUE (ad_domain_key, username_key)
                );

                CREATE TABLE IF NOT EXISTS maintain_tool_sessions (
                    id BIGSERIAL PRIMARY KEY,
                    user_id BIGINT NOT NULL REFERENCES maintain_tool_users(id) ON DELETE CASCADE,
                    token_hash CHAR(64) NOT NULL UNIQUE,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    expires_at TIMESTAMPTZ NOT NULL,
                    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    revoked_at TIMESTAMPTZ
                );

                CREATE INDEX IF NOT EXISTS maintain_tool_sessions_active_idx
                    ON maintain_tool_sessions (token_hash, expires_at)
                    WHERE revoked_at IS NULL;

                CREATE TABLE IF NOT EXISTS maintain_tool_operation_logs (
                    id BIGSERIAL PRIMARY KEY,
                    user_id BIGINT REFERENCES maintain_tool_users(id) ON DELETE SET NULL,
                    ad_domain TEXT,
                    username TEXT,
                    method TEXT,
                    path TEXT NOT NULL,
                    route TEXT,
                    resource_type TEXT,
                    site TEXT,
                    vm TEXT,
                    service TEXT,
                    target_action TEXT,
                    file_path TEXT,
                    secondary_file_path TEXT,
                    target_user_id BIGINT,
                    target_domain TEXT,
                    target_username TEXT,
                    connection_id TEXT,
                    variable_names TEXT[] NOT NULL DEFAULT '{}',
                    exit_code INTEGER,
                    client_disconnected BOOLEAN,
                    status_code INTEGER NOT NULL,
                    success BOOLEAN NOT NULL,
                    client_ip TEXT,
                    duration_ms INTEGER,
                    error_message TEXT,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                );

                CREATE INDEX IF NOT EXISTS maintain_tool_operation_logs_created_idx
                    ON maintain_tool_operation_logs (created_at DESC);

                CREATE INDEX IF NOT EXISTS maintain_tool_operation_logs_user_idx
                    ON maintain_tool_operation_logs (user_id, created_at DESC);
                """
                )
                await connection.execute(
                    """
                    ALTER TABLE maintain_tool_users
                        ADD COLUMN IF NOT EXISTS display_name TEXT NOT NULL DEFAULT '',
                        ADD COLUMN IF NOT EXISTS department TEXT NOT NULL DEFAULT '',
                        ADD COLUMN IF NOT EXISTS company TEXT NOT NULL DEFAULT '',
                        ADD COLUMN IF NOT EXISTS mail TEXT NOT NULL DEFAULT '',
                        ADD COLUMN IF NOT EXISTS mail_nickname TEXT NOT NULL DEFAULT '',
                        ADD COLUMN IF NOT EXISTS is_dev BOOLEAN NOT NULL DEFAULT FALSE,
                        ADD COLUMN IF NOT EXISTS is_local_admin BOOLEAN NOT NULL DEFAULT FALSE,
                        ADD COLUMN IF NOT EXISTS enabled BOOLEAN NOT NULL DEFAULT FALSE,
                        ADD COLUMN IF NOT EXISTS provisioned BOOLEAN NOT NULL DEFAULT FALSE,
                        ADD COLUMN IF NOT EXISTS password_hash TEXT,
                        ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

                    ALTER TABLE maintain_tool_users
                        ALTER COLUMN last_login_at DROP NOT NULL,
                        ALTER COLUMN enabled SET DEFAULT FALSE;

                    ALTER TABLE maintain_tool_operation_logs
                        ADD COLUMN IF NOT EXISTS route TEXT,
                        ADD COLUMN IF NOT EXISTS resource_type TEXT,
                        ADD COLUMN IF NOT EXISTS site TEXT,
                        ADD COLUMN IF NOT EXISTS vm TEXT,
                        ADD COLUMN IF NOT EXISTS service TEXT,
                        ADD COLUMN IF NOT EXISTS target_action TEXT,
                        ADD COLUMN IF NOT EXISTS file_path TEXT,
                        ADD COLUMN IF NOT EXISTS secondary_file_path TEXT,
                        ADD COLUMN IF NOT EXISTS target_user_id BIGINT,
                        ADD COLUMN IF NOT EXISTS target_domain TEXT,
                        ADD COLUMN IF NOT EXISTS target_username TEXT,
                        ADD COLUMN IF NOT EXISTS connection_id TEXT,
                        ADD COLUMN IF NOT EXISTS variable_names TEXT[] NOT NULL DEFAULT '{}',
                        ADD COLUMN IF NOT EXISTS exit_code INTEGER,
                        ADD COLUMN IF NOT EXISTS client_disconnected BOOLEAN;
                    """
                )
                await connection.execute(
                    """
                    DO $$
                    BEGIN
                        IF EXISTS (
                            SELECT 1
                            FROM information_schema.columns
                            WHERE table_schema = current_schema()
                              AND table_name = 'maintain_tool_operation_logs'
                              AND column_name = 'details'
                        ) THEN
                            EXECUTE $migration$
                                UPDATE maintain_tool_operation_logs
                                SET route = COALESCE(route, details->>'route'),
                                    site = COALESCE(
                                        site,
                                        details->>'site',
                                        details #>> '{path_params,site}',
                                        (
                                            SELECT item->>1
                                            FROM jsonb_array_elements(COALESCE(details->'query', '[]'::JSONB)) AS item
                                            WHERE item->>0 = 'site'
                                            LIMIT 1
                                        )
                                    ),
                                    vm = COALESCE(
                                        vm,
                                        details->>'vm',
                                        details #>> '{path_params,vm}',
                                        (
                                            SELECT item->>1
                                            FROM jsonb_array_elements(COALESCE(details->'query', '[]'::JSONB)) AS item
                                            WHERE item->>0 = 'vm'
                                            LIMIT 1
                                        )
                                    ),
                                    service = COALESCE(
                                        service,
                                        details->>'service',
                                        details #>> '{path_params,service}'
                                    ),
                                    target_action = COALESCE(
                                        target_action,
                                        details->>'action',
                                        details #>> '{path_params,action}'
                                    ),
                                    target_user_id = COALESCE(
                                        target_user_id,
                                        CASE
                                            WHEN COALESCE(details #>> '{path_params,user_id}', '') ~ '^[0-9]+$'
                                            THEN (details #>> '{path_params,user_id}')::BIGINT
                                            ELSE NULL
                                        END
                                    ),
                                    connection_id = COALESCE(
                                        connection_id,
                                        details #>> '{path_params,connection_id}'
                                    ),
                                    exit_code = COALESCE(
                                        exit_code,
                                        CASE
                                            WHEN COALESCE(details->>'exit_code', '') ~ '^-?[0-9]+$'
                                            THEN (details->>'exit_code')::INTEGER
                                            ELSE NULL
                                        END
                                    ),
                                    client_disconnected = COALESCE(
                                        client_disconnected,
                                        CASE
                                            WHEN details ? 'client_disconnected'
                                            THEN (details->>'client_disconnected')::BOOLEAN
                                            ELSE NULL
                                        END
                                    ),
                                    variable_names = CASE
                                        WHEN jsonb_typeof(details->'variable_names') = 'array'
                                        THEN ARRAY(
                                            SELECT jsonb_array_elements_text(details->'variable_names')
                                        )
                                        ELSE variable_names
                                    END,
                                    resource_type = COALESCE(
                                        resource_type,
                                        CASE
                                            WHEN action = 'websocket.execute' THEN 'action'
                                            WHEN action LIKE 'websocket.%shell' THEN 'shell'
                                            WHEN action LIKE 'authentication.%' OR path LIKE '/api/auth/%'
                                                THEN 'authentication'
                                            WHEN path LIKE '/api/sftp/%' THEN 'remote_file'
                                            WHEN path LIKE '/api/remote-file/%' THEN 'remote_file'
                                            WHEN path LIKE '/api/users%' THEN 'user'
                                            WHEN path LIKE '/api/configs%' THEN 'config'
                                            WHEN path LIKE '/api/scripts%' THEN 'script'
                                            WHEN path LIKE '/api/debug/connections%' THEN 'connection'
                                            WHEN path LIKE '/api/audit/%' THEN 'audit'
                                            ELSE 'request'
                                        END
                                    )
                                WHERE details IS NOT NULL
                            $migration$;
                            EXECUTE 'ALTER TABLE maintain_tool_operation_logs DROP COLUMN details';
                        END IF;
                    END
                    $$;

                    CREATE INDEX IF NOT EXISTS maintain_tool_operation_logs_file_idx
                        ON maintain_tool_operation_logs (file_path, created_at DESC)
                        WHERE file_path IS NOT NULL;
                    """
                )
                await connection.execute(
                    """
                    ALTER TABLE maintain_tool_operation_logs
                        DROP COLUMN IF EXISTS action,
                        DROP COLUMN IF EXISTS user_agent;
                    """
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
                    _validate_bootstrap_password(postgres.local_admin.password)
                    password_hash = await asyncio.to_thread(_hash_password, postgres.local_admin.password)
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
                        postgres.local_admin.username,
                        LOCAL_DOMAIN,
                        postgres.local_admin.username.casefold(),
                        postgres.local_admin.display_name,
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
                        _validate_bootstrap_password(postgres.local_admin.password)
                        password_hash = await asyncio.to_thread(_hash_password, postgres.local_admin.password)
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
                await connection.execute(
                    """
                    CREATE UNIQUE INDEX IF NOT EXISTS maintain_tool_users_local_admin_idx
                        ON maintain_tool_users ((is_local_admin))
                        WHERE is_local_admin = TRUE;
                    """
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


def _user_from_record(record: asyncpg.Record) -> AuditUser:
    return AuditUser(
        id=int(record["id"]),
        ad_domain=str(record["ad_domain"]),
        username=str(record["username"]),
        display_name=str(record["display_name"]),
        is_dev=bool(record["is_dev"]),
        is_local_admin=bool(record["is_local_admin"]),
    )


async def authenticate_user(ad_domain: str, username: str, password: str) -> Optional[AuditUser]:
    record = await _require_pool().fetchrow(
        """
        SELECT
            id,
            ad_domain,
            username,
            display_name,
            is_dev,
            is_local_admin,
            enabled,
            password_hash
        FROM maintain_tool_users
        WHERE ad_domain_key = $1
          AND username_key = $2
          AND enabled = TRUE
          AND provisioned = TRUE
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
            user_record = await connection.fetchrow(
                """
                UPDATE maintain_tool_users
                SET last_login_at = NOW(),
                    updated_at = NOW()
                WHERE id = $1
                  AND enabled = TRUE
                  AND provisioned = TRUE
                RETURNING id, ad_domain, username, display_name, is_dev, is_local_admin
                """,
                user.id,
            )
            if user_record is None:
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
        """
        UPDATE maintain_tool_sessions AS sessions
        SET last_seen_at = NOW()
        FROM maintain_tool_users AS users
        WHERE sessions.user_id = users.id
          AND sessions.token_hash = $1
          AND sessions.revoked_at IS NULL
          AND sessions.expires_at > NOW()
          AND users.enabled = TRUE
          AND users.provisioned = TRUE
        RETURNING
            users.id,
            users.ad_domain,
            users.username,
            users.display_name,
            users.is_dev,
            users.is_local_admin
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


async def create_ad_user(profile: dict[str, str], is_dev: bool) -> dict[str, Any]:
    ad_domain = profile["dc"].strip()
    username = profile["sAMAccountName"].strip()
    if not ad_domain or not username:
        raise ValueError("AD domain and username are required.")
    if ad_domain.casefold() == LOCAL_DOMAIN:
        raise ValueError("The local domain is reserved for the bootstrap administrator.")

    try:
        record = await _require_pool().fetchrow(
            f"""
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
            RETURNING {_MANAGED_USER_COLUMNS}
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
            if permission_changed or disabled_now or password_hash is not None:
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


async def record_operation(
    *,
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
            error_message
        )
        VALUES (
            $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
            $11, $12, $13, $14, $15, $16, $17, $18, $19, $20,
            $21, $22, $23, $24, $25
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

from __future__ import annotations

import hashlib
import json
import os
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

import asyncpg
import httpx

from . import config_store

AD_AUTH_URL_ENV = "MAINTAIN_TOOL_AD_AUTH_URL"
AD_VERIFY_SSL_ENV = "MAINTAIN_TOOL_AD_VERIFY_SSL"
AD_AUTH_TIMEOUT_ENV = "MAINTAIN_TOOL_AD_AUTH_TIMEOUT_SECONDS"
SESSION_TTL_ENV = "MAINTAIN_TOOL_SESSION_TTL_HOURS"
SESSION_COOKIE_ENV = "MAINTAIN_TOOL_SESSION_COOKIE"
SESSION_COOKIE_SECURE_ENV = "MAINTAIN_TOOL_SESSION_COOKIE_SECURE"
DEFAULT_AD_AUTH_URL = "https://ad-dc-1.lab/auth/token"
DEFAULT_SESSION_COOKIE = "maintain_tool_session"


class AuthenticationServiceError(RuntimeError):
    pass


@dataclass(frozen=True)
class AuditUser:
    id: int
    ad_domain: str
    username: str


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
            await connection.execute(
                """
                CREATE TABLE IF NOT EXISTS maintain_tool_users (
                    id BIGSERIAL PRIMARY KEY,
                    ad_domain TEXT NOT NULL,
                    username TEXT NOT NULL,
                    ad_domain_key TEXT NOT NULL,
                    username_key TEXT NOT NULL,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    last_login_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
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
                    action TEXT NOT NULL,
                    method TEXT,
                    path TEXT NOT NULL,
                    status_code INTEGER NOT NULL,
                    success BOOLEAN NOT NULL,
                    client_ip TEXT,
                    user_agent TEXT,
                    duration_ms INTEGER,
                    details JSONB NOT NULL DEFAULT '{}'::JSONB,
                    error_message TEXT,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                );

                CREATE INDEX IF NOT EXISTS maintain_tool_operation_logs_created_idx
                    ON maintain_tool_operation_logs (created_at DESC);

                CREATE INDEX IF NOT EXISTS maintain_tool_operation_logs_user_idx
                    ON maintain_tool_operation_logs (user_id, created_at DESC);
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


async def authenticate_with_ad(ad_domain: str, username: str, password: str) -> bool:
    url = os.getenv(AD_AUTH_URL_ENV, DEFAULT_AD_AUTH_URL).strip()
    if not url:
        raise RuntimeError(f"{AD_AUTH_URL_ENV} must not be empty.")

    timeout = _env_float(AD_AUTH_TIMEOUT_ENV, 10.0, 0.1)
    verify_ssl = _env_bool(AD_VERIFY_SSL_ENV, True)
    try:
        async with httpx.AsyncClient(verify=verify_ssl, timeout=timeout, follow_redirects=False) as client:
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


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _user_from_record(record: asyncpg.Record) -> AuditUser:
    return AuditUser(
        id=int(record["id"]),
        ad_domain=str(record["ad_domain"]),
        username=str(record["username"]),
    )


async def create_session(ad_domain: str, username: str) -> tuple[AuditUser, str]:
    pool = _require_pool()
    token = secrets.token_urlsafe(48)
    expires_at = datetime.now(timezone.utc) + timedelta(seconds=session_ttl_seconds())

    async with pool.acquire() as connection:
        async with connection.transaction():
            user_record = await connection.fetchrow(
                """
                INSERT INTO maintain_tool_users (
                    ad_domain,
                    username,
                    ad_domain_key,
                    username_key,
                    last_login_at
                )
                VALUES ($1, $2, $3, $4, NOW())
                ON CONFLICT (ad_domain_key, username_key)
                DO UPDATE SET
                    ad_domain = EXCLUDED.ad_domain,
                    username = EXCLUDED.username,
                    last_login_at = NOW()
                RETURNING id, ad_domain, username
                """,
                ad_domain,
                username,
                ad_domain.casefold(),
                username.casefold(),
            )
            if user_record is None:
                raise RuntimeError("Failed to create or update the authenticated user.")

            await connection.execute(
                """
                INSERT INTO maintain_tool_sessions (user_id, token_hash, expires_at)
                VALUES ($1, $2, $3)
                """,
                user_record["id"],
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
        RETURNING users.id, users.ad_domain, users.username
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


async def record_operation(
    *,
    user: Optional[AuditUser],
    action: str,
    method: Optional[str],
    path: str,
    status_code: int,
    success: bool,
    client_ip: Optional[str],
    user_agent: Optional[str],
    duration_ms: Optional[int] = None,
    details: Optional[dict[str, Any]] = None,
    error_message: Optional[str] = None,
    ad_domain: Optional[str] = None,
    username: Optional[str] = None,
) -> None:
    actor_domain = user.ad_domain if user is not None else ad_domain
    actor_username = user.username if user is not None else username
    details_json = json.dumps(details or {}, ensure_ascii=True, default=str)

    await _require_pool().execute(
        """
        INSERT INTO maintain_tool_operation_logs (
            user_id,
            ad_domain,
            username,
            action,
            method,
            path,
            status_code,
            success,
            client_ip,
            user_agent,
            duration_ms,
            details,
            error_message
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::JSONB, $13)
        """,
        user.id if user is not None else None,
        actor_domain,
        actor_username,
        action[:500],
        method[:20] if method else None,
        path[:2000],
        status_code,
        success,
        client_ip[:255] if client_ip else None,
        user_agent[:1000] if user_agent else None,
        duration_ms,
        details_json,
        error_message[:2000] if error_message else None,
    )


async def list_operations(
    *,
    limit: int,
    offset: int,
    ad_domain: Optional[str],
    username: Optional[str],
) -> list[dict[str, Any]]:
    records = await _require_pool().fetch(
        """
        SELECT
            id,
            user_id,
            ad_domain,
            username,
            action,
            method,
            path,
            status_code,
            success,
            client_ip,
            user_agent,
            duration_ms,
            details,
            error_message,
            created_at
        FROM maintain_tool_operation_logs
        WHERE ($3::TEXT IS NULL OR ad_domain ILIKE '%' || $3 || '%')
          AND ($4::TEXT IS NULL OR username ILIKE '%' || $4 || '%')
        ORDER BY created_at DESC, id DESC
        LIMIT $1 OFFSET $2
        """,
        limit,
        offset,
        ad_domain,
        username,
    )
    operations = []
    for record in records:
        operation = dict(record)
        if isinstance(operation["details"], str):
            operation["details"] = json.loads(operation["details"])
        operations.append(operation)
    return operations

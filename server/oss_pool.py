"""S3 clients scoped to a user session, site and instance."""

from contextlib import contextmanager
from dataclasses import dataclass, field
import threading
import time
from typing import Iterator

import boto3
from botocore.client import BaseClient
from botocore.config import Config

from .models import OssInstanceConfig


@dataclass
class _Entry:
    config: OssInstanceConfig = field(repr=False)
    client: BaseClient = field(repr=False)
    lock: threading.RLock = field(default_factory=threading.RLock)
    used_at: float = field(default_factory=time.monotonic)


_lock = threading.Lock()
_clients: dict[tuple[str, str, str], _Entry] = {}
IDLE_SECONDS = 300


def _new_client(config: OssInstanceConfig) -> BaseClient:
    # A new Session avoids boto3's process-wide default session and credential chain.
    return boto3.session.Session().client(
        "s3",
        endpoint_url=config.endpoint,
        region_name=config.region,
        aws_access_key_id=config.access_key,
        aws_secret_access_key=config.secret_key,
        verify=config.verify_ssl,
        config=Config(
            signature_version="s3v4",
            s3={"addressing_style": "path" if config.path_style else "virtual"},
            connect_timeout=10,
            read_timeout=60,
            retries={"total_max_attempts": 2, "mode": "standard"},
        ),
    )


@contextmanager
def lease_client(owner: str, site: str, instance: str, config: OssInstanceConfig) -> Iterator[BaseClient]:
    key = (owner, site, instance)
    while True:
        with _lock:
            entry = _clients.get(key)
            if entry is None:
                entry = _Entry(config.model_copy(deep=True), _new_client(config))
                _clients[key] = entry
        entry.lock.acquire()
        with _lock:
            current = _clients.get(key) is entry
        if not current:
            entry.lock.release()
            continue
        if entry.config != config:
            with _lock:
                if _clients.get(key) is entry:
                    del _clients[key]
            try:
                entry.client.close()
            finally:
                entry.lock.release()
            continue
        break
    try:
        yield entry.client
    finally:
        entry.used_at = time.monotonic()
        entry.lock.release()


def close_clients(*, owner: str | None = None, site: str | None = None, instance: str | None = None) -> int:
    with _lock:
        keys = [
            key for key in _clients
            if (owner is None or key[0] == owner)
            and (site is None or key[1] == site)
            and (instance is None or key[2] == instance)
        ]
        entries = [_clients.pop(key) for key in keys]
    for entry in entries:
        with entry.lock:
            entry.client.close()
    return len(entries)


def close_idle_clients() -> None:
    now = time.monotonic()
    with _lock:
        entries = list(_clients.items())
    for key, entry in entries:
        if not entry.lock.acquire(blocking=False):
            continue
        try:
            with _lock:
                expired = _clients.get(key) is entry and now - entry.used_at >= IDLE_SECONDS
                if expired:
                    del _clients[key]
            if expired:
                entry.client.close()
        finally:
            entry.lock.release()

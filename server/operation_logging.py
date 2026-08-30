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

import json
import logging
import os
from datetime import datetime, timezone
from logging.handlers import TimedRotatingFileHandler
from pathlib import Path
from typing import Any, Mapping, Optional


LOG_DIR_ENV = "MAINTAIN_TOOL_LOG_DIR"
LOG_LEVEL_ENV = "MAINTAIN_TOOL_LOG_LEVEL"
DEFAULT_LOG_DIR = "logs"
DEFAULT_LOG_LEVEL = "INFO"
LOG_RETENTION_DAYS = 30
OPERATION_LOGGER_NAME = "maintain_tool.operations"
_configured = False


def _rotating_handler(path: Path, formatter: logging.Formatter) -> TimedRotatingFileHandler:
    handler = TimedRotatingFileHandler(
        path,
        when="midnight",
        interval=1,
        backupCount=LOG_RETENTION_DAYS,
        encoding="utf-8",
        utc=True,
    )
    handler.setFormatter(formatter)
    return handler


def configure_logging() -> Path:
    global _configured

    log_dir = Path(os.getenv(LOG_DIR_ENV, DEFAULT_LOG_DIR)).expanduser().resolve()
    if _configured:
        return log_dir

    log_dir.mkdir(parents=True, exist_ok=True)
    level_name = os.getenv(LOG_LEVEL_ENV, DEFAULT_LOG_LEVEL).strip().upper() or DEFAULT_LOG_LEVEL
    level = getattr(logging, level_name, logging.INFO)

    root_logger = logging.getLogger()
    root_logger.setLevel(level)
    root_logger.addHandler(
        _rotating_handler(
            log_dir / "application.log",
            logging.Formatter("%(asctime)s %(levelname)s %(name)s %(message)s"),
        )
    )

    operation_logger = logging.getLogger(OPERATION_LOGGER_NAME)
    operation_logger.setLevel(logging.INFO)
    operation_logger.propagate = False
    operation_logger.addHandler(
        _rotating_handler(log_dir / "operations.jsonl", logging.Formatter("%(message)s"))
    )
    _configured = True
    return log_dir


def _compact_mapping(values: Mapping[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in values.items() if value is not None and value != ""}


def log_operation(
    *,
    started_at: datetime,
    user: Any,
    method: Optional[str],
    path: str,
    route: Optional[str],
    status_code: int,
    success: bool,
    client_ip: Optional[str],
    duration_ms: Optional[int],
    target: Any,
    error_message: Optional[str],
    ad_domain: Optional[str],
    username: Optional[str],
) -> None:
    configure_logging()
    is_websocket = method == "WEBSOCKET"
    actor = _compact_mapping(
        {
            "user_id": user.id if user is not None else None,
            "domain": user.ad_domain if user is not None else ad_domain,
            "username": user.username if user is not None else username,
            "display_name": user.display_name if user is not None else None,
        }
    )
    operation_target = _compact_mapping(
        {
            "resource_type": target.resource_type,
            "site": target.site,
            "vm": target.vm,
            "service": target.service,
            "action": target.target_action,
            "file_path": target.file_path,
            "secondary_file_path": target.secondary_file_path,
            "target_user_id": target.target_user_id,
            "target_domain": target.target_domain,
            "target_username": target.target_username,
            "connection_id": target.connection_id,
            "variable_names": target.variable_names,
            "ssh_user": target.ssh_user,
            "ssh_host": target.ssh_host,
            "ssh_port": target.ssh_port,
        }
    )
    request = _compact_mapping(
        {
            "method": None if is_websocket else method,
            "path": None if is_websocket else path,
            "route": None if is_websocket else route,
            "client_ip": client_ip,
        }
    )
    result = _compact_mapping(
        {
            "success": success,
            "status_code": status_code,
            "duration_ms": duration_ms,
            "exit_code": target.exit_code,
            "client_disconnected": target.client_disconnected,
            "error": error_message,
        }
    )
    event = {
        "timestamp": started_at.astimezone(timezone.utc).isoformat(),
        "event": "operation",
        "actor": actor,
        "request": request,
        "target": operation_target,
        "result": result,
    }
    logging.getLogger(OPERATION_LOGGER_NAME).info(
        json.dumps(event, ensure_ascii=False, separators=(",", ":"))
    )

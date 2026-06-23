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
import os
import subprocess
from pathlib import Path
from typing import Any


UNKNOWN = "unknown"


def _git_hash(root_dir: Path) -> str | None:
    try:
        result = subprocess.run(
            ["git", "rev-parse", "--short", "HEAD"],
            cwd=root_dir,
            check=True,
            capture_output=True,
            text=True,
        )
    except (FileNotFoundError, subprocess.CalledProcessError):
        return None
    return result.stdout.strip() or None


def _load_version_file(root_dir: Path) -> dict[str, Any]:
    version_path = root_dir / "version.json"
    if not version_path.exists():
        return {}
    try:
        payload = json.loads(version_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}
    return payload if isinstance(payload, dict) else {}


def get_version_info(root_dir: Path) -> dict[str, str]:
    payload = _load_version_file(root_dir)
    git_hash = _git_hash(root_dir)
    backend_hash = os.getenv("MAINTAIN_TOOL_BACKEND_HASH") or str(payload.get("backend_hash") or git_hash or UNKNOWN)
    frontend_hash = os.getenv("MAINTAIN_TOOL_FRONTEND_HASH") or str(payload.get("frontend_hash") or backend_hash)

    return {
        "version": str(payload.get("version") or os.getenv("MAINTAIN_TOOL_VERSION") or backend_hash),
        "frontend_hash": frontend_hash,
        "backend_hash": backend_hash,
        "build_time": str(payload.get("build_time") or os.getenv("MAINTAIN_TOOL_BUILD_TIME") or UNKNOWN),
    }

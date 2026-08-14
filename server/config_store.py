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
import re
from pathlib import Path
from typing import List

from .models import AdApiConfig, ConfigSummary, PostgresConfig, ScriptsConfig, SiteConfig, SshRuntimeConfig


ROOT_DIR = Path(__file__).resolve().parent.parent
CONFIG_DIR = ROOT_DIR / "configs"

_SAFE_SITE_RE = re.compile(r"^[A-Za-z0-9_.-]+$")
_SCRIPTS_FILENAME = "scripts.json"
_POSTGRES_FILENAME = "postgres.json"
_POSTGRES_EXAMPLE_FILENAME = "postgres.example.json"
_AD_FILENAME = "ad.json"
_AD_EXAMPLE_FILENAME = "ad.example.json"
_SSH_FILENAME = "ssh.json"
_SSH_EXAMPLE_FILENAME = "ssh.example.json"
_RESERVED_FILENAMES = {
    _SCRIPTS_FILENAME,
    _POSTGRES_FILENAME,
    _POSTGRES_EXAMPLE_FILENAME,
    _AD_FILENAME,
    _AD_EXAMPLE_FILENAME,
    _SSH_FILENAME,
    _SSH_EXAMPLE_FILENAME,
}
_RESERVED_SITE_NAMES = {Path(filename).stem for filename in _RESERVED_FILENAMES}


class ConfigStoreError(ValueError):
    pass


def ensure_config_dir() -> None:
    CONFIG_DIR.mkdir(parents=True, exist_ok=True)


def _validate_site_name(site: str) -> str:
    if not site or not _SAFE_SITE_RE.match(site):
        raise ConfigStoreError("site must contain only letters, numbers, dot, dash, or underscore")
    if site in _RESERVED_SITE_NAMES:
        raise ConfigStoreError(f"site name '{site}' is reserved")
    return site


def _site_path(site: str) -> Path:
    return CONFIG_DIR / f"{_validate_site_name(site)}.json"


def _scripts_path() -> Path:
    return CONFIG_DIR / _SCRIPTS_FILENAME


def _postgres_path() -> Path:
    return CONFIG_DIR / _POSTGRES_FILENAME


def _ad_path() -> Path:
    return CONFIG_DIR / _AD_FILENAME


def _ssh_path() -> Path:
    return CONFIG_DIR / _SSH_FILENAME


def _iter_site_paths() -> List[Path]:
    return [path for path in sorted(CONFIG_DIR.glob("*.json")) if path.name not in _RESERVED_FILENAMES]


def _validate_script_id(script_id: str) -> str:
    if not script_id or not _SAFE_SITE_RE.match(script_id):
        raise ConfigStoreError("script id must contain only letters, numbers, dot, dash, or underscore")
    return script_id


def list_configs() -> List[ConfigSummary]:
    ensure_config_dir()
    configs: List[ConfigSummary] = []
    for path in _iter_site_paths():
        cfg = load_config(path.stem)
        service_count = sum(len(vm.services) for vm in cfg.vms.values())
        action_count = sum(
            len(service.actions)
            for vm in cfg.vms.values()
            for service in vm.services.values()
        )
        configs.append(
            ConfigSummary(
                site=cfg.site,
                vm_count=len(cfg.vms),
                service_count=service_count,
                action_count=action_count,
            )
        )
    return configs


def load_config(site: str) -> SiteConfig:
    ensure_config_dir()
    path = _site_path(site)
    if not path.exists():
        raise FileNotFoundError(f"config for site '{site}' does not exist")
    with path.open("r", encoding="utf-8") as fp:
        data = json.load(fp)
    return SiteConfig.model_validate(data)


def load_all_configs() -> dict[str, SiteConfig]:
    ensure_config_dir()
    combined: dict[str, SiteConfig] = {}
    for path in _iter_site_paths():
        cfg = load_config(path.stem)
        combined[cfg.site] = cfg
    return combined


def save_config(config: SiteConfig) -> SiteConfig:
    ensure_config_dir()
    _validate_site_name(config.site)
    path = _site_path(config.site)
    payload = config.model_dump(mode="json", exclude_none=True)
    with path.open("w", encoding="utf-8") as fp:
        json.dump(payload, fp, ensure_ascii=False, indent=2)
        fp.write("\n")
    return config


def load_scripts() -> ScriptsConfig:
    ensure_config_dir()
    path = _scripts_path()
    if not path.exists():
        return ScriptsConfig()
    with path.open("r", encoding="utf-8") as fp:
        data = json.load(fp)
    return ScriptsConfig.model_validate(data)


def save_scripts(config: ScriptsConfig) -> ScriptsConfig:
    ensure_config_dir()

    seen_ids: set[str] = set()
    for script in config.scripts:
        script_id = _validate_script_id(script.id)
        if script_id in seen_ids:
            raise ConfigStoreError(f"duplicate script id '{script_id}'")
        seen_ids.add(script_id)

    path = _scripts_path()
    payload = config.model_dump(mode="json", exclude_none=True)
    with path.open("w", encoding="utf-8") as fp:
        json.dump(payload, fp, ensure_ascii=False, indent=2)
        fp.write("\n")
    return config


def load_postgres_config() -> PostgresConfig:
    ensure_config_dir()
    path = _postgres_path()
    if not path.exists():
        raise FileNotFoundError(
            f"PostgreSQL config does not exist: {path}. "
            f"Copy {_POSTGRES_EXAMPLE_FILENAME} to {_POSTGRES_FILENAME} and update its values."
        )
    with path.open("r", encoding="utf-8") as fp:
        data = json.load(fp)
    return PostgresConfig.model_validate(data)


def load_ad_config() -> AdApiConfig:
    ensure_config_dir()
    path = _ad_path()
    if not path.exists():
        return AdApiConfig()
    with path.open("r", encoding="utf-8") as fp:
        data = json.load(fp)
    return AdApiConfig.model_validate(data)


def load_ssh_config() -> SshRuntimeConfig:
    """Load SSH timing config on demand so edits apply without a restart."""

    ensure_config_dir()
    path = _ssh_path()
    if not path.exists():
        return SshRuntimeConfig()
    with path.open("r", encoding="utf-8") as fp:
        data = json.load(fp)
    return SshRuntimeConfig.model_validate(data)


def save_ad_config(config: AdApiConfig) -> AdApiConfig:
    ensure_config_dir()
    path = _ad_path()
    payload = config.model_dump(mode="json", exclude_none=True)
    with path.open("w", encoding="utf-8") as fp:
        json.dump(payload, fp, ensure_ascii=False, indent=2)
        fp.write("\n")
    return config


def delete_config(site: str) -> None:
    path = _site_path(site)
    if not path.exists():
        raise FileNotFoundError(f"config for site '{site}' does not exist")
    path.unlink()

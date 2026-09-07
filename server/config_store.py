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
import re
import tempfile
from pathlib import Path
from typing import Any, List

from .models import SQLiteConfig, AdApiConfig, ConfigSummary, PostgresConfig, ScriptsConfig, SiteConfig, SshRuntimeConfig


ROOT_DIR = Path(__file__).resolve().parent.parent
CONFIG_DIR = ROOT_DIR / "configs"

_SAFE_SITE_RE = re.compile(r"^[A-Za-z0-9_.-]+$")
_SCRIPTS_FILENAME = "scripts.json"
_POSTGRES_FILENAME = "postgres.json"
_POSTGRES_EXAMPLE_FILENAME = "postgres.example.json"
_AD_FILENAME = "ad.json"
_SSH_FILENAME = "ssh.json"


class ConfigStoreError(ValueError):
    pass


class ConfigAlreadyExistsError(ConfigStoreError):
    pass


def ensure_config_dir() -> None:
    CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    _site_config_dir().mkdir(parents=True, exist_ok=True)


def _site_config_dir() -> Path:
    return CONFIG_DIR / "sites"


def _validate_site_name(site: str) -> str:
    if not site or not _SAFE_SITE_RE.match(site):
        raise ConfigStoreError("site must contain only letters, numbers, dot, dash, or underscore")
    return site


def _site_path(site: str) -> Path:
    return _site_config_dir() / f"{_validate_site_name(site)}.json"


def _scripts_path() -> Path:
    return CONFIG_DIR / _SCRIPTS_FILENAME


def _postgres_path() -> Path:
    return CONFIG_DIR / _POSTGRES_FILENAME


def _ad_path() -> Path:
    return CONFIG_DIR / _AD_FILENAME


def _ssh_path() -> Path:
    return CONFIG_DIR / _SSH_FILENAME


def _iter_site_paths() -> List[Path]:
    return sorted(_site_config_dir().glob("*.json"))


def _validate_script_id(script_id: str) -> str:
    if not script_id or not _SAFE_SITE_RE.match(script_id):
        raise ConfigStoreError("script id must contain only letters, numbers, dot, dash, or underscore")
    return script_id


def _write_json_atomically(path: Path, payload: dict[str, Any], *, overwrite: bool = True) -> None:
    """Durably prepare JSON beside its target, then publish it in one filesystem operation."""
    temporary_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=path.parent,
            prefix=f".{path.name}.",
            suffix=".tmp",
            delete=False,
        ) as fp:
            temporary_path = Path(fp.name)
            json.dump(payload, fp, ensure_ascii=False, indent=2)
            fp.write("\n")
            fp.flush()
            os.fsync(fp.fileno())

        if overwrite:
            if path.exists():
                temporary_path.chmod(path.stat().st_mode)
            os.replace(temporary_path, path)
            temporary_path = None
        else:
            try:
                os.link(temporary_path, path)
            except FileExistsError as exc:
                raise ConfigAlreadyExistsError(f"config for site '{path.stem}' already exists") from exc
    finally:
        if temporary_path is not None:
            temporary_path.unlink(missing_ok=True)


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
                tag=cfg.tag,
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
    _write_json_atomically(path, payload)
    return config


def create_config(config: SiteConfig) -> SiteConfig:
    ensure_config_dir()
    _validate_site_name(config.site)
    path = _site_path(config.site)
    payload = config.model_dump(mode="json", exclude_none=True)
    _write_json_atomically(path, payload, overwrite=False)
    return config


def rename_config(site: str, new_site: str) -> SiteConfig:
    source = _site_path(site)
    validated_new_site = _validate_site_name(new_site)
    if site != validated_new_site and site.casefold() == validated_new_site.casefold():
        raise ConfigStoreError("new site name must differ by more than capitalization")
    target = _site_path(validated_new_site)
    if not source.exists():
        raise FileNotFoundError(f"config for site '{site}' does not exist")
    if target.exists():
        raise ConfigAlreadyExistsError(f"config for site '{new_site}' already exists")

    config = load_config(site)
    renamed = config.model_copy(update={"site": validated_new_site})
    payload = renamed.model_dump(mode="json", exclude_none=True)
    temporary_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=target.parent,
            prefix=f".{target.name}.",
            suffix=".tmp",
            delete=False,
        ) as fp:
            temporary_path = Path(fp.name)
            json.dump(payload, fp, ensure_ascii=False, indent=2)
            fp.write("\n")
            fp.flush()
            os.fsync(fp.fileno())
        os.link(temporary_path, target)
    except FileExistsError as exc:
        raise ConfigAlreadyExistsError(f"config for site '{new_site}' already exists") from exc
    except Exception:
        raise
    finally:
        if temporary_path is not None:
            temporary_path.unlink(missing_ok=True)

    try:
        source.unlink()
    except Exception:
        target.unlink(missing_ok=True)
        raise
    return renamed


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
    _write_json_atomically(path, payload)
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
    _write_json_atomically(path, payload)
    return config


def delete_config(site: str) -> None:
    path = _site_path(site)
    if not path.exists():
        raise FileNotFoundError(f"config for site '{site}' does not exist")
    path.unlink()


def load_sqlite_config() -> SQLiteConfig:
    path = CONFIG_DIR / "sqlite.json"
    if not path.exists():
        raise FileNotFoundError(f"SQLite config does not exist: {path}. Copy sqlite.example.json to sqlite.json.")
    return SQLiteConfig.model_validate_json(path.read_text(encoding="utf-8"))

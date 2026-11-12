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
import hashlib
import os
import re
import tempfile
from copy import deepcopy
from pathlib import Path
from typing import Any, List

from .file_lock import exclusive_file_lock
from .models import SQLiteConfig, AdApiConfig, ConfigSummary, PostgresConfig, ScriptsConfig, SiteConfig, SshRuntimeConfig


ROOT_DIR = Path(__file__).resolve().parent.parent
CONFIG_DIR = ROOT_DIR / "configs"

_SAFE_SITE_RE = re.compile(r"^[A-Za-z0-9_.-]+$")
_SCRIPTS_FILENAME = "scripts.json"
_TAG_COLORS_FILENAME = "tag-colors.json"
_POSTGRES_FILENAME = "postgres.json"
_POSTGRES_EXAMPLE_FILENAME = "postgres.example.json"
_AD_FILENAME = "ad.json"
_SSH_FILENAME = "ssh.json"


class ConfigStoreError(ValueError):
    pass


class ConfigAlreadyExistsError(ConfigStoreError):
    pass


class GlobalKeyNotFoundError(ConfigStoreError):
    pass


class GlobalKeyInUseError(ConfigStoreError):
    def __init__(self, alias: str, references: list[str]):
        self.references = references
        super().__init__(f"global key '{alias}' is still referenced")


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


def _tag_colors_path() -> Path:
    return CONFIG_DIR / _TAG_COLORS_FILENAME


def load_tag_colors() -> dict[str, str]:
    path = _tag_colors_path()
    if not path.exists():
        return {}
    with path.open(encoding="utf-8") as fp:
        colors = json.load(fp)
    if not isinstance(colors, dict) or any(
        not isinstance(tag, str) or not tag or not isinstance(color, str)
        or (color != "" and not re.fullmatch(r"#[0-9a-fA-F]{6}", color))
        for tag, color in colors.items()
    ):
        raise ConfigStoreError("tag-colors.json must map tag names to #RRGGBB colors")
    return colors


def save_tag_color(tag: str, color: str) -> None:
    ensure_config_dir()
    if not tag or tag != tag.strip() or (color != "" and not re.fullmatch(r"#[0-9a-fA-F]{6}", color)):
        raise ConfigStoreError("tag color requires a tag name and a #RRGGBB color or empty string")
    with exclusive_file_lock(CONFIG_DIR / ".tag-colors.lock"):
        colors = load_tag_colors()
        colors[tag] = color
        _write_json_atomically(_tag_colors_path(), colors)


def create_tag(tag: str, color: str) -> None:
    if not tag or tag != tag.strip() or not re.fullmatch(r"#[0-9a-fA-F]{6}", color):
        raise ConfigStoreError("tag requires a name and a #RRGGBB color")
    ensure_config_dir()
    with exclusive_file_lock(CONFIG_DIR / ".tag-colors.lock"):
        colors = load_tag_colors()
        if tag in colors:
            raise ConfigAlreadyExistsError(f"tag '{tag}' already exists")
        colors[tag] = color
        _write_json_atomically(_tag_colors_path(), colors)


def rename_tag_color(tag: str, new_tag: str) -> None:
    ensure_config_dir()
    with exclusive_file_lock(CONFIG_DIR / ".tag-colors.lock"):
        colors = load_tag_colors()
        if new_tag in colors:
            raise ConfigAlreadyExistsError(f"tag '{new_tag}' already exists")
        color = colors.pop(tag, "")
        colors[new_tag] = color
        _write_json_atomically(_tag_colors_path(), colors)


def delete_tag_color(tag: str) -> None:
    ensure_config_dir()
    with exclusive_file_lock(CONFIG_DIR / ".tag-colors.lock"):
        colors = load_tag_colors()
        if tag not in colors:
            raise ConfigStoreError(f"tag '{tag}' does not exist")
        del colors[tag]
        _write_json_atomically(_tag_colors_path(), colors)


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


def _write_json_atomically(path: Path, payload: dict[str, Any], *, overwrite: bool = True, private: bool = False) -> None:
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
            if path.exists() and not private:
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


def _key_store_lock():
    # Use the same cross-platform lock as the one-time migration command.
    return exclusive_file_lock(CONFIG_DIR / ".keys.lock")


def _load_keys() -> dict[str, str]:
    path = CONFIG_DIR / "keys.json"
    if not path.exists():
        return {}
    with path.open(encoding="utf-8") as fp:
        data = json.load(fp)
    keys = data.get("keys") if isinstance(data, dict) else None
    if not isinstance(keys, dict) or any(
        not isinstance(name, str) or not name or not isinstance(value, str)
        for name, value in keys.items()
    ):
        raise ConfigStoreError("keys.json must contain a 'keys' object mapping names to strings")
    return keys


def _write_keys(keys: dict[str, str]) -> None:
    _write_json_atomically(CONFIG_DIR / "keys.json", {"keys": keys}, private=True)


def _site_key_reference_payloads(alias: str) -> list[tuple[Path, dict[str, Any], list[dict[str, str]]]]:
    matches = []
    for path in _iter_site_paths():
        with path.open(encoding="utf-8") as fp:
            data = json.load(fp)
        vms = data.get("vms") if isinstance(data, dict) else None
        if not isinstance(vms, dict):
            raise ConfigStoreError(f"{path.name} must contain a 'vms' object")
        usages = [
            {"site": path.stem, "vm": vm_name, "field": field}
            for vm_name, vm in vms.items()
            if isinstance(vm, dict)
            for field in ("key_ref", "putty_key_ref")
            if vm.get(field) == alias
        ]
        if usages:
            matches.append((path, data, usages))
    return matches


def get_global_key_usages(alias: str) -> list[dict[str, str]]:
    ensure_config_dir()
    with _key_store_lock():
        if alias not in _load_keys():
            raise GlobalKeyNotFoundError(f"global key '{alias}' does not exist")
        return [
            usage
            for _, _, usages in _site_key_reference_payloads(alias)
            for usage in usages
        ]


def rename_global_key(alias: str, new_alias: str) -> str:
    ensure_config_dir()
    with _key_store_lock():
        keys = _load_keys()
        if alias not in keys:
            raise GlobalKeyNotFoundError(f"global key '{alias}' does not exist")
        if alias == new_alias:
            return keys[alias]
        if new_alias in keys:
            raise ConfigAlreadyExistsError(f"global key '{new_alias}' already exists")

        references = _site_key_reference_payloads(alias)
        staged_keys = dict(keys)
        staged_keys[new_alias] = staged_keys[alias]
        _write_keys(staged_keys)

        written: list[tuple[Path, dict[str, Any]]] = []
        try:
            for path, original, _ in references:
                updated = deepcopy(original)
                for vm in updated["vms"].values():
                    if not isinstance(vm, dict):
                        continue
                    for field in ("key_ref", "putty_key_ref"):
                        if vm.get(field) == alias:
                            vm[field] = new_alias
                _write_json_atomically(path, updated)
                written.append((path, original))
            del staged_keys[alias]
            _write_keys(staged_keys)
        except BaseException:
            rollback_errors = []
            for path, original in reversed(written):
                try:
                    _write_json_atomically(path, original)
                except Exception as exc:
                    rollback_errors.append(exc)
            try:
                _write_keys(keys)
            except Exception as exc:
                rollback_errors.append(exc)
            if rollback_errors:
                raise ConfigStoreError("failed to roll back global key rename") from rollback_errors[0]
            raise
        return staged_keys[new_alias]


def delete_global_key(alias: str) -> None:
    ensure_config_dir()
    with _key_store_lock():
        keys = _load_keys()
        if alias not in keys:
            raise GlobalKeyNotFoundError(f"global key '{alias}' does not exist")
        references = sorted({
            f"{usage['site']}/{usage['vm']}"
            for _, _, usages in _site_key_reference_payloads(alias)
            for usage in usages
        })
        if references:
            raise GlobalKeyInUseError(alias, references)
        del keys[alias]
        _write_keys(keys)


def _resolve_site_keys(data: dict[str, Any]) -> None:
    keys = None
    for vm in data.get("vms", {}).values():
        for field in ("key", "putty_key"):
            reference = vm.get(f"{field}_ref")
            if reference is None:
                continue
            if not isinstance(reference, str) or not reference:
                raise ConfigStoreError(f"{field}_ref must be a non-empty string")
            if field in vm:
                raise ConfigStoreError(f"configure either {field} or {field}_ref, not both")
            if keys is None:
                keys = _load_keys()
            if reference not in keys:
                raise ConfigStoreError(f"unknown SSH key reference '{reference}'")
            vm[field] = keys[reference]


def _site_payload(config: SiteConfig) -> dict[str, Any]:
    payload = config.model_dump(mode="json", exclude_none=True)
    with _key_store_lock():
        keys = _load_keys()
        changed = False
        for vm in payload["vms"].values():
            for field in ("key", "putty_key"):
                reference = vm.get(f"{field}_ref")
                if reference:
                    if reference not in keys:
                        raise ConfigStoreError(f"unknown SSH key reference '{reference}'")
                    vm.pop(field, None)
                    continue
                value = vm.pop(field, None)
                if value is None:
                    continue
                reference = next((name for name, stored in keys.items() if stored == value), None)
                if reference is None:
                    reference = "key-" + hashlib.sha256(value.encode("utf-8")).hexdigest()
                    # A human may already have assigned this name to different content.
                    while reference in keys:
                        reference += "-new"
                    keys[reference] = value
                    changed = True
                vm[f"{field}_ref"] = reference
        if changed:
            # Publish secrets first: failure to save the site can only leave unused keys.
            _write_keys(keys)
    return payload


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
    _resolve_site_keys(data)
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
    payload = _site_payload(config)
    _write_json_atomically(path, payload, private=bool(config.oss_instances))
    return load_config(config.site)


def create_config(config: SiteConfig) -> SiteConfig:
    ensure_config_dir()
    _validate_site_name(config.site)
    path = _site_path(config.site)
    payload = _site_payload(config)
    _write_json_atomically(path, payload, overwrite=False, private=bool(config.oss_instances))
    return load_config(config.site)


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
    payload = _site_payload(renamed)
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

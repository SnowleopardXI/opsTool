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
"""Interactive, backed-up migration: python3 -m server.migrate_keys."""
from __future__ import annotations

import argparse
import base64
import copy
import hashlib
import json
import os
from pathlib import Path
import tempfile
from datetime import datetime
from uuid import uuid4

from . import config_store
from .file_lock import exclusive_file_lock
from .models import SiteConfig


class MigrationError(ValueError):
    pass


def key_content(value: str, key_root: Path) -> str:
    """Compare text and Base64 by content; store Base64 without decrypting keys."""
    value = value.strip()
    if "PRIVATE KEY" in value or value.startswith("PuTTY-User-Key-File-"):
        decoded = value
    else:
        compact = "".join(value.split(",", 1)[-1].split()) if value.startswith("data:") else "".join(value.split())
        try:
            decoded = base64.b64decode(compact + "=" * (-len(compact) % 4), validate=True).decode("utf-8")
        except (ValueError, UnicodeDecodeError):
            decoded = ""
        if not ("PRIVATE KEY" in decoded or decoded.startswith("PuTTY-User-Key-File-")):
            if len(value) > 260 or "\n" in value or not (value.startswith(("~", ".", "/")) or "/" in value or "\\" in value):
                raise MigrationError("密钥既不是私钥正文、Base64，也不是有效文件路径")
            path = Path(value).expanduser()
            if not path.is_absolute():
                path = key_root / path
            try:
                decoded = path.read_text(encoding="utf-8")
            except (OSError, UnicodeError):
                raise MigrationError("无法读取引用的私钥文件") from None
    decoded = decoded.replace("\r\n", "\n").strip()
    if not ("PRIVATE KEY" in decoded or decoded.startswith("PuTTY-User-Key-File-")):
        raise MigrationError("内容不是支持的私钥格式")
    return base64.b64encode((decoded + "\n").encode("utf-8")).decode("ascii")


def scan(config_dir: Path, key_root: Path):
    sites_dir = config_dir / "sites"
    if not sites_dir.is_dir():
        raise MigrationError(f"站点目录不存在：{sites_dir}")
    paths = sorted(sites_dir.glob("*.json"))
    keys_path = config_dir / "keys.json"
    snapshots = {path: path.read_bytes() for path in paths}
    snapshots[keys_path] = keys_path.read_bytes() if keys_path.exists() else None
    try:
        keys = json.loads(snapshots[keys_path])["keys"] if snapshots[keys_path] is not None else {}
        if not isinstance(keys, dict) or any(not isinstance(k, str) or not isinstance(v, str) for k, v in keys.items()):
            raise ValueError()
    except (ValueError, KeyError, TypeError):
        raise MigrationError("keys.json 格式错误") from None
    sites, groups = {}, {}
    for path in paths:
        try:
            data = json.loads(snapshots[path])
            SiteConfig.model_validate(data)
        except (ValueError, TypeError):
            raise MigrationError(f"站点配置格式错误：{path.name}") from None
        sites[path] = data
        for name, vm in data.get("vms", {}).items():
            for field in ("key", "putty_key"):
                reference = vm.get(f"{field}_ref")
                value = vm.get(field)
                if reference is not None:
                    if value is not None:
                        raise MigrationError(f"{path.name}/{name}: {field} 与引用同时存在")
                    if reference not in keys:
                        raise MigrationError(f"{path.name}/{name}: 密钥引用不存在")
                    value = keys[reference]
                if not value:
                    continue
                try:
                    canonical = key_content(value, key_root)
                except MigrationError as exc:
                    raise MigrationError(f"{path.name}/{name}/{field}: {exc}") from None
                groups.setdefault(canonical, []).append((path, name, field, reference))
    return snapshots, keys, sites, groups


def valid_alias(value: str) -> bool:
    return bool(value) and len(value) <= 100 and not any(ord(c) < 32 or c in "/\\" for c in value)


def atomic_bytes(path: Path, content: bytes) -> None:
    fd, temporary = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as fp:
            fp.write(content)
            fp.flush()
            os.fsync(fp.fileno())
        os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)


def json_bytes(data) -> bytes:
    return (json.dumps(data, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


def migrate(config_dir: Path, key_root: Path, *, dry_run=False, ask=input, report=print):
    snapshots, keys, sites, groups = scan(config_dir, key_root)
    report(f"扫描到 {len(sites)} 个站点，{sum(len(s.get('vms', {})) for s in sites.values())} 个 VM，{len(groups)} 组不同密钥。")
    updated_keys = dict(keys)
    updated_sites = copy.deepcopy(sites)
    for index, (content, members) in enumerate(groups.items(), 1):
        fingerprint = hashlib.sha256(base64.b64decode(content)).hexdigest()[:12]
        report(f"\n密钥组 {index}/{len(groups)}，内容指纹 {fingerprint}：")
        for path, vm, field, reference in members:
            report(f"  {path.name} / {vm} / {field}" + (f"（当前别名：{reference}）" if reference else ""))
        if dry_run:
            continue
        default = next((m[3] for m in members if m[3] and not m[3].startswith("key-")), "")
        while True:
            alias = ask(f"请输入本组密钥别名{' [' + default + ']' if default else ''}：").strip() or default
            if not valid_alias(alias):
                report("别名不能为空、超过 100 字符或包含斜杠、控制字符，请重新输入。")
                continue
            if alias in updated_keys:
                try:
                    same = key_content(updated_keys[alias], key_root) == content
                except MigrationError:
                    same = False
                if not same:
                    report("该别名已被另一把密钥使用，请重新输入。")
                    continue
            break
        updated_keys[alias] = content
        for path, vm, field, _ in members:
            updated_sites[path]["vms"][vm].pop(field, None)
            updated_sites[path]["vms"][vm][f"{field}_ref"] = alias
    if dry_run:
        report("只读检查结束，未写入文件，也未显示密钥正文。")
        return None
    if not groups:
        report("没有需要迁移的密钥。")
        return None
    keys_path = config_dir / "keys.json"
    writes = {path: json_bytes(data) for path, data in updated_sites.items() if data != sites[path]}
    if updated_keys != keys:
        writes[keys_path] = json_bytes({"keys": updated_keys})
    if not writes:
        report("别名和引用均未变化，无需写入或备份。")
        return None
    # The shared lock serializes key writers; site editors must be stopped.
    with exclusive_file_lock(config_dir / ".keys.lock"):
        if sorted((config_dir / "sites").glob("*.json")) != list(sites):
            raise MigrationError("询问期间站点列表发生变化，请重新执行")
        for path, original in snapshots.items():
            current = path.read_bytes() if path.exists() else None
            if current != original:
                raise MigrationError(f"询问期间配置发生变化：{path.name}，请重新执行")
        backup = config_dir / "backups" / f"key-migration-{datetime.now():%Y%m%d-%H%M%S}-{uuid4().hex[:8]}"
        backup.mkdir(parents=True, mode=0o700)
        (backup / "sites").mkdir(mode=0o700)
        # All backups must succeed before the first live file is changed.
        for path, original in snapshots.items():
            if original is not None:
                atomic_bytes(backup / path.relative_to(config_dir), original)
        atomic_bytes(backup / "manifest.json", json_bytes({"keys_existed": snapshots[keys_path] is not None, "sites": [p.name for p in sites]}))
        report(f"原始文件已备份：{backup}")
        completed = []
        try:
            # Publish global data before any references to it.
            for path in [keys_path, *sites]:
                if path not in writes:
                    continue
                atomic_bytes(path, writes[path])
                completed.append(path)
        except BaseException:
            # Keep global entries if any site could not be restored.
            errors = []
            for path in reversed(completed):
                if path == keys_path and errors:
                    continue
                try:
                    original = snapshots[path]
                    if original is None:
                        path.unlink(missing_ok=True)
                    else:
                        atomic_bytes(path, original)
                except OSError:
                    errors.append(path.name)
            if errors:
                raise MigrationError(f"写入失败且部分回滚失败：{', '.join(errors)}；请使用备份 {backup} 恢复") from None
            report("写入失败，已恢复原始文件；备份仍保留。")
            raise
        report(f"迁移完成：{len(groups)} 组密钥，替换 {sum(p != keys_path for p in writes)} 个站点文件。")
        return backup


def main() -> None:
    parser = argparse.ArgumentParser(description="按密钥聚合 VM，交互设置别名，备份并迁移站点 JSON")
    parser.add_argument("--config-dir", type=Path, default=config_store.CONFIG_DIR)
    parser.add_argument("--key-root", type=Path, default=config_store.ROOT_DIR, help="旧相对私钥路径的基准目录")
    parser.add_argument("--dry-run", action="store_true", help="仅列出分组，不询问、不写入")
    args = parser.parse_args()
    try:
        migrate(args.config_dir.resolve(), args.key_root.resolve(), dry_run=args.dry_run)
    except (EOFError, KeyboardInterrupt):
        parser.exit(1, "\n迁移已取消。\n")
    except (MigrationError, OSError) as exc:
        parser.exit(1, f"迁移失败：{exc}\n")


if __name__ == "__main__":
    main()

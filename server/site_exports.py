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
"""Build a downloadable inventory without persisting exported secrets."""
from __future__ import annotations

import io
import re
import zipfile

from openpyxl import Workbook
from openpyxl.styles import Font

from .connection_exports import ConnectionExportError, private_key_export
from .models import SiteConfig


def _sheet(book: Workbook, name: str, headers: list[str]):
    # Excel titles are case-insensitive and limited to 31 characters.
    stem = re.sub(r"[\x00-\x1f\\/*?:\[\]]", "_", name).strip("'")[:31] or "Site"
    title = stem
    index = 1
    while title.casefold() in {s.casefold() for s in book.sheetnames}:
        suffix = f"_{index}"
        title = stem[:31 - len(suffix)] + suffix
        index += 1
    sheet = book.create_sheet(title)
    _row(sheet, headers)
    sheet.freeze_panes = "A2"
    for cell in sheet[1]:
        cell.font = Font(bold=True)
    return sheet


def _row(sheet, values):
    sheet.append(values)
    for cell in sheet[sheet.max_row]:
        if isinstance(cell.value, str):
            # Configuration values are text, never Excel formulas.
            cell.data_type = "s"


def _xlsx(book: Workbook) -> bytes:
    for sheet in book:
        sheet.auto_filter.ref = sheet.dimensions
        for column in sheet.columns:
            sheet.column_dimensions[column[0].column_letter].width = min(
                65, max(12, max(len(str(cell.value or "")) for cell in column) + 2)
            )
    buffer = io.BytesIO()
    book.save(buffer)
    return buffer.getvalue()


def inventory_zip(configs: dict[str, SiteConfig]) -> bytes:
    inventory, urls = Workbook(), Workbook()
    inventory.remove(inventory.active)
    urls.remove(urls.active)
    mapping = _sheet(inventory, "Key Config", ["Site", "VM", "Format", "Key alias", "ZIP path"])
    url_sheet = _sheet(urls, "Site URLs", ["Site", "group", "name", "URL"])
    files: dict[tuple[str, str, str], str] = {}
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as archive:
        for site, config in sorted(configs.items()):
            sheet = _sheet(inventory, site, ["Site", "VM", "Host", "Port", "User", "Protocol", "Auth method", "Jump Site", "Jump VM", "OpenSSH Key alias", "PuTTY Key alias", "Service", "Path", "IS sudo", "Password"])
            for vm_name, vm in config.vms.items():
                aliases = []
                for field, fmt in (("key", "openssh"), ("putty_key", "putty")):
                    value = getattr(vm, field)
                    alias = getattr(vm, f"{field}_ref") or (f"{site}/{vm_name}/{fmt}" if value else "")
                    aliases.append(alias)
                    if not value:
                        continue
                    try:
                        content = private_key_export(vm, fmt)
                    except ConnectionExportError:
                        raise ConnectionExportError(f"Cannot export key for site '{site}', VM '{vm_name}', format '{fmt}'.") from None
                    identity = (alias, fmt, content)
                    if identity not in files:
                        stem = re.sub(r"[^A-Za-z0-9_.-]", "_", alias).strip(".")[:80] or "key"
                        path = f"keys/{len(files) + 1:04d}-{stem}.{'ppk' if fmt == 'putty' else 'key'}"
                        files[identity] = path
                        entry = zipfile.ZipInfo(path)
                        entry.compress_type = zipfile.ZIP_DEFLATED
                        entry.external_attr = 0o100600 << 16
                        archive.writestr(entry, content)
                    _row(mapping, [site, vm_name, fmt, alias, files[identity]])
                methods = []
                if vm.key or vm.putty_key:
                    methods.append("private_key")
                if vm.password:
                    methods.append("password")
                base = [site, vm_name, vm.ip, vm.port, vm.user, "SSH", ", ".join(methods), vm.jump_site or (site if vm.jump_vm else ""), vm.jump_vm or "", *aliases]
                for service_name, service in vm.services.items():
                    _row(sheet, base + [service_name, service.location, service.use_sudo, vm.password or ""])
                if not vm.services:
                    _row(sheet, base + ["", "", "", vm.password or ""])
            for group in config.link_groups:
                for link in group.links:
                    _row(url_sheet, [site, group.name, link.name, link.url])
        archive.writestr("sites.xlsx", _xlsx(inventory))
        archive.writestr("site-urls.xlsx", _xlsx(urls))
    return output.getvalue()

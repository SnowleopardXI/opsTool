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

from .config_store import load_config
from .models import SiteConfig, VMConfig


def jump_site_name(site: str, vm: VMConfig) -> str:
    return vm.jump_site or site


def load_jump_vm(site: str, vm: VMConfig, current_config: SiteConfig | None = None) -> VMConfig | None:
    if not vm.jump_vm:
        return None
    jump_site = jump_site_name(site, vm)
    jump_config = current_config if current_config is not None and jump_site == site else load_config(jump_site)
    jump_vm = jump_config.vms.get(vm.jump_vm)
    if jump_vm is None:
        raise ValueError(f"SSH jump VM '{jump_site}/{vm.jump_vm}' does not exist.")
    if jump_vm.jump_vm:
        raise ValueError(f"SSH jump VM '{jump_site}/{vm.jump_vm}' must be directly reachable.")
    return jump_vm

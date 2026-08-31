from __future__ import annotations

from server.audit import AuditUser
from server.models import ServiceConfig, SiteConfig, VMConfig


def make_user(**overrides: object) -> AuditUser:
    values: dict[str, object] = {
        "id": 1,
        "ad_domain": "local",
        "username": "admin",
        "display_name": "Administrator",
        "is_dev": True,
        "is_local_admin": True,
        "all_sites": True,
        "sites": frozenset(),
        "remote_access_all_sites": True,
        "remote_access_sites": frozenset(),
    }
    values.update(overrides)
    return AuditUser(**values)  # type: ignore[arg-type]


def make_vm(**overrides: object) -> VMConfig:
    values: dict[str, object] = {
        "ip": "10.0.0.10",
        "user": "ops",
        "port": 22,
        "password": "secret",
        "services": {
            "api": ServiceConfig(location="/srv/api", actions={"restart": "systemctl restart api"}),
        },
    }
    values.update(overrides)
    return VMConfig(**values)


def make_site(site: str = "lab", **vm_overrides: object) -> SiteConfig:
    return SiteConfig(site=site, vms={"vm1": make_vm(**vm_overrides)})

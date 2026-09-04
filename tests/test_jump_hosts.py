from __future__ import annotations

import unittest
from unittest.mock import patch

from server.jump_hosts import load_jump_vm
from server.models import SiteConfig
from tests.factories import make_vm


class JumpHostTests(unittest.TestCase):
    def test_loads_jump_vm_from_configured_site(self) -> None:
        gateway = SiteConfig(site="gateway", vms={"bastion": make_vm(ip="10.0.0.1")})
        target = make_vm(jump_site="gateway", jump_vm="bastion")

        with patch("server.jump_hosts.load_config", return_value=gateway) as load_config:
            jump_vm = load_jump_vm("app", target)

        load_config.assert_called_once_with("gateway")
        self.assertEqual(jump_vm, gateway.vms["bastion"])

    def test_defaults_jump_site_to_target_site(self) -> None:
        lab = SiteConfig(site="lab", vms={"bastion": make_vm(ip="10.0.0.1")})
        target = make_vm(jump_vm="bastion")

        with patch("server.jump_hosts.load_config") as load_config:
            jump_vm = load_jump_vm("lab", target, lab)

        load_config.assert_not_called()
        self.assertEqual(jump_vm, lab.vms["bastion"])

    def test_rejects_a_jump_vm_that_requires_another_jump(self) -> None:
        gateway = SiteConfig(
            site="gateway",
            vms={
                "edge": make_vm(),
                "bastion": make_vm(jump_vm="edge"),
            },
        )
        target = make_vm(jump_site="gateway", jump_vm="bastion")

        with patch("server.jump_hosts.load_config", return_value=gateway):
            with self.assertRaisesRegex(ValueError, "directly reachable"):
                load_jump_vm("app", target)


if __name__ == "__main__":
    unittest.main()

from __future__ import annotations

import unittest

from pydantic import ValidationError

from server.models import (
    HealthCheckConfig,
    LocalAdminConfig,
    PostgresConfig,
    SharedScript,
    ScriptsConfig,
    SiteConfig,
    SshRuntimeConfig,
    UserUpdateRequest,
)
from tests.factories import make_vm


class ModelValidationTests(unittest.TestCase):
    def test_postgres_pool_minimum_cannot_exceed_maximum(self) -> None:
        with self.assertRaisesRegex(ValidationError, "min_pool_size"):
            PostgresConfig(
                host="db",
                database="maintain",
                user="ops",
                min_pool_size=5,
                max_pool_size=2,
                local_admin=LocalAdminConfig(password="strong-pass"),
            )

    def test_user_update_requires_at_least_one_change(self) -> None:
        with self.assertRaisesRegex(ValidationError, "at least one user field"):
            UserUpdateRequest()
        self.assertTrue(UserUpdateRequest(enabled=True).enabled)

    def test_health_check_timeout_is_bounded(self) -> None:
        with self.assertRaises(ValidationError):
            HealthCheckConfig(timeout_seconds=0)
        with self.assertRaises(ValidationError):
            HealthCheckConfig(timeout_seconds=301)

    def test_ssh_runtime_timeouts_must_be_positive(self) -> None:
        with self.assertRaises(ValidationError):
            SshRuntimeConfig(connect_timeout_seconds=0)
        with self.assertRaises(ValidationError):
            SshRuntimeConfig(ssh_page_idle_timeout_seconds=0)
        with self.assertRaises(ValidationError):
            SshRuntimeConfig(ssh_page_idle_prompt_timeout_seconds=0)

    def test_site_rejects_invalid_or_multi_hop_jump_vms(self) -> None:
        with self.assertRaisesRegex(ValidationError, "does not exist"):
            SiteConfig(site="lab", vms={"target": make_vm(jump_vm="missing")})
        with self.assertRaisesRegex(ValidationError, "cannot use itself"):
            SiteConfig(site="lab", vms={"target": make_vm(jump_vm="target")})
        with self.assertRaisesRegex(ValidationError, "directly reachable"):
            SiteConfig(
                site="lab",
                vms={
                    "jump-1": make_vm(),
                    "jump-2": make_vm(jump_vm="jump-1"),
                    "target": make_vm(jump_vm="jump-2"),
                },
            )

    def test_site_accepts_cross_site_jump_reference_for_catalog_validation(self) -> None:
        config = SiteConfig(
            site="app",
            vms={"target": make_vm(jump_site="gateway", jump_vm="bastion")},
        )
        self.assertEqual(config.vms["target"].jump_site, "gateway")
        self.assertEqual(config.vms["target"].jump_vm, "bastion")

    def test_mutable_defaults_are_not_shared(self) -> None:
        first = ScriptsConfig()
        second = ScriptsConfig()
        first.scripts.append(SharedScript(id="one", name="One", body="true"))
        self.assertEqual(second.scripts, [])

    def test_site_tag_is_optional_trimmed_and_length_limited(self) -> None:
        self.assertEqual(SiteConfig(site="legacy").tag, "")
        self.assertEqual(SiteConfig(site="prod", tag="  Production  ").tag, "Production")
        with self.assertRaises(ValidationError):
            SiteConfig(site="too-long", tag="x" * 101)


if __name__ == "__main__":
    unittest.main()

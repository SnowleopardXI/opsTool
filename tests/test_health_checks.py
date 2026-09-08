from __future__ import annotations

import base64
import unittest
from unittest.mock import patch

from server import health_checks
from server.health_checks import ParsedHealthCheck
from server.models import HealthCheckConfig, ScriptsConfig, ServiceConfig, SharedScript
from tests.factories import make_vm


class HealthCheckTests(unittest.TestCase):
    def test_output_is_trimmed_to_a_bounded_size(self) -> None:
        value = "x" * (health_checks.MAX_OUTPUT_LENGTH + 10)
        trimmed = health_checks._trim_output(value)
        self.assertTrue(trimmed.endswith("... output truncated ..."))
        self.assertLess(len(trimmed), len(value) + 30)

    def test_batched_command_quotes_names_locations_scripts_and_timeouts(self) -> None:
        command = health_checks._build_vm_health_command([("api service", "/srv/my app", "echo 'ok'", 7)])
        self.assertIn("'api service'", command)
        self.assertIn("'/srv/my app'", command)
        self.assertIn("base64", command)
        self.assertIn(" 7 ", command)

    def test_shared_health_check_uses_saved_script_and_renders_variables(self) -> None:
        vm = make_vm(
            health_check=None,
            services={
                "api": ServiceConfig(
                    health_check=HealthCheckConfig(
                        script="ignored",
                        script_id="2",
                        variables={"service": "api service"},
                    ),
                    actions={},
                )
            },
        )
        scripts = ScriptsConfig(scripts=[SharedScript(id="2", name="Health Check", body="check {{service}}")])

        with (
            patch("server.executor.load_scripts", return_value=scripts),
            patch("server.health_checks._run_vm_health_checks", return_value={}) as run_checks,
        ):
            health_checks._run_named_vm_health_checks("lab", "vm1", vm, "now")

        self.assertEqual(run_checks.call_args.args[1], [("api", ".", "check 'api service'", 10)])

    def test_missing_shared_health_script_does_not_fall_back_to_inline_script(self) -> None:
        with patch("server.executor.load_scripts", return_value=ScriptsConfig()):
            with self.assertRaisesRegex(KeyError, "shared script 'missing' not found"):
                health_checks._health_check_script(HealthCheckConfig(script="true", script_id="missing"))

    def test_parser_handles_success_failure_and_malformed_lines(self) -> None:
        healthy_output = base64.b64encode(b"ready").decode()
        output = f"ignored\n{health_checks.RESULT_PREFIX}api\t0\t2\t{healthy_output}\n{health_checks.RESULT_PREFIX}db\t1\tbad\t%%%"
        parsed = health_checks._parse_vm_health_output(output)
        self.assertEqual(parsed["api"], ParsedHealthCheck("healthy", 0, 2, "ready", ""))
        self.assertEqual(parsed["db"].status, "unhealthy")
        self.assertIsNone(parsed["db"].duration_seconds)

    def test_named_checks_return_unknown_for_unconfigured_entries(self) -> None:
        vm = make_vm(
            password=None,
            health_check=None,
            services={"api": ServiceConfig(location="/srv", health_check=None, actions={})},
        )
        response = health_checks._run_named_vm_health_checks("lab", "vm1", vm, "now")
        self.assertEqual(response.vms[0].status, "unknown")
        self.assertEqual(response.services[0].status, "unknown")

    def test_named_checks_map_remote_results_to_vm_and_service_models(self) -> None:
        vm = make_vm(
            health_check=HealthCheckConfig(script="true"),
            services={"api": ServiceConfig(health_check=HealthCheckConfig(script="false"), actions={})},
        )
        remote = {
            health_checks.VM_CHECK_NAME: ParsedHealthCheck("healthy", 0, 1, "ok", ""),
            "api": ParsedHealthCheck("unhealthy", 1, 2, "failed", "boom"),
        }
        with patch("server.health_checks._run_vm_health_checks", return_value=remote):
            response = health_checks._run_named_vm_health_checks("lab", "vm1", vm, "now")
        self.assertEqual(response.vms[0].status, "healthy")
        self.assertEqual(response.services[0].error, "boom")

    def test_jump_resolution_error_is_reported_per_configured_check(self) -> None:
        vm = make_vm(
            health_check=HealthCheckConfig(script="true"),
            services={"api": ServiceConfig(health_check=HealthCheckConfig(script="true"), actions={})},
        )

        response = health_checks._run_named_vm_health_checks(
            "lab",
            "vm1",
            vm,
            "now",
            connection_error="jump VM missing",
        )

        self.assertEqual(response.vms[0].status, "unhealthy")
        self.assertEqual(response.vms[0].error, "jump VM missing")
        self.assertEqual(response.services[0].status, "unhealthy")
        self.assertEqual(response.services[0].error, "jump VM missing")


if __name__ == "__main__":
    unittest.main()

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

import base64
from dataclasses import dataclass
from datetime import datetime, timezone
import shlex
from typing import Iterable

from .config_store import load_config
from .executor import _render_script, _shared_script_body
from .jump_hosts import load_jump_vm
from .models import HealthCheckConfig, HealthChecksResponse, ServiceHealthResult, VMConfig, VMHealthResult
from .ssh_client import open_ssh_client


RESULT_PREFIX = "\x1e"
MAX_OUTPUT_LENGTH = 4000
VM_CHECK_NAME = "__vm__"


@dataclass
class ParsedHealthCheck:
    status: str
    exit_code: int | None = None
    duration_seconds: int | None = None
    output: str = ""
    error: str = ""


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _trim_output(value: str) -> str:
    if len(value) <= MAX_OUTPUT_LENGTH:
        return value
    return value[:MAX_OUTPUT_LENGTH] + "\n... output truncated ..."


def _health_check_script(health_check: HealthCheckConfig) -> str:
    script_id = health_check.script_id.strip() if health_check.script_id else ""
    return _shared_script_body(script_id) if script_id else health_check.script


def _health_result(
    site: str,
    vm_name: str,
    service_name: str,
    status: str,
    *,
    checked_at: str,
    exit_code: int | None = None,
    duration_seconds: int | None = None,
    output: str = "",
    error: str = "",
) -> ServiceHealthResult:
    return ServiceHealthResult(
        site=site,
        vm=vm_name,
        service=service_name,
        status=status,
        checked_at=checked_at,
        exit_code=exit_code,
        duration_seconds=duration_seconds,
        output=_trim_output(output),
        error=error,
    )


def _vm_health_result(
    site: str,
    vm_name: str,
    status: str,
    *,
    checked_at: str,
    exit_code: int | None = None,
    duration_seconds: int | None = None,
    output: str = "",
    error: str = "",
) -> VMHealthResult:
    return VMHealthResult(
        site=site,
        vm=vm_name,
        status=status,
        checked_at=checked_at,
        exit_code=exit_code,
        duration_seconds=duration_seconds,
        output=_trim_output(output),
        error=error,
    )


def _build_vm_health_command(checks: Iterable[tuple[str, str, str, int]]) -> str:
    lines = [
        "set +e",
        "__mt_health_check() {",
        "  __mt_name=$1",
        "  __mt_location=$2",
        "  __mt_timeout=$3",
        "  __mt_script=$4",
        "  __mt_started=$(date +%s)",
        "  if command -v timeout >/dev/null 2>&1; then",
        '    __mt_output=$(cd "$__mt_location" && timeout "${__mt_timeout}s" bash -lc "$__mt_script" 2>&1)',
        "    __mt_code=$?",
        "  else",
        '    __mt_output=$(cd "$__mt_location" && bash -lc "$__mt_script" 2>&1)',
        "    __mt_code=$?",
        "  fi",
        "  __mt_finished=$(date +%s)",
        '  __mt_encoded=$(printf "%s" "$__mt_output" | base64 | tr -d "\\n")',
        '  printf "\\036%s\\t%s\\t%s\\t%s\\n" "$__mt_name" "$__mt_code" "$((__mt_finished - __mt_started))" "$__mt_encoded"',
        "}",
    ]

    for service_name, location, script, timeout_seconds in checks:
        lines.append(
            "__mt_health_check "
            f"{shlex.quote(service_name)} "
            f"{shlex.quote(location or '.')} "
            f"{shlex.quote(str(timeout_seconds))} "
            f"{shlex.quote(script)}"
        )
    return "\n".join(lines)


def _parse_vm_health_output(output: str) -> dict[str, ParsedHealthCheck]:
    results: dict[str, ParsedHealthCheck] = {}
    for line in output.split("\n"):
        if not line.startswith(RESULT_PREFIX):
            continue
        parts = line[len(RESULT_PREFIX) :].split("\t", 3)
        if len(parts) != 4:
            continue
        service_name, exit_code_text, duration_text, encoded_output = parts
        try:
            exit_code = int(exit_code_text)
        except ValueError:
            exit_code = None
        try:
            duration_seconds = int(duration_text)
        except ValueError:
            duration_seconds = None
        try:
            check_output = base64.b64decode(encoded_output.encode("ascii"), validate=False).decode("utf-8", errors="replace")
        except Exception:
            check_output = ""
        results[service_name] = ParsedHealthCheck(
            "healthy" if exit_code == 0 else "unhealthy",
            exit_code=exit_code,
            duration_seconds=duration_seconds,
            output=check_output,
        )
    return results


def _run_vm_health_checks(
    vm: VMConfig,
    checks: list[tuple[str, str, str, int]],
    jump_vm: VMConfig | None = None,
) -> dict[str, ParsedHealthCheck]:
    check_names = [check_name for check_name, _location, _script, _timeout_seconds in checks]
    if not checks:
        return {}

    client = None
    try:
        command = _build_vm_health_command(checks)
        client = open_ssh_client(vm, jump_vm=jump_vm)
        stdin, stdout, stderr = client.exec_command(f"bash -lc {shlex.quote(command)}")
        stdin.close()
        output = stdout.read().decode("utf-8", errors="replace")
        error_output = stderr.read().decode("utf-8", errors="replace")
        exit_code = stdout.channel.recv_exit_status()
        parsed = _parse_vm_health_output(output)
        results = {check_name: parsed[check_name] for check_name in check_names if check_name in parsed}

        missing = [check_name for check_name in check_names if check_name not in parsed]
        if missing:
            detail = error_output or output or f"health check command exited with code {exit_code}"
            results.update(
                {
                    check_name: ParsedHealthCheck(
                        "unhealthy",
                        exit_code=exit_code,
                        error=_trim_output(detail),
                    )
                    for check_name in missing
                }
            )
        return results
    except Exception as exc:
        return {
            check_name: ParsedHealthCheck(
                "unhealthy",
                error=str(exc),
            )
            for check_name in check_names
        }
    finally:
        if client is not None:
            client.close()


def _run_named_vm_health_checks(
    site: str,
    vm_name: str,
    vm: VMConfig,
    checked_at: str,
    jump_vm: VMConfig | None = None,
    connection_error: str = "",
) -> HealthChecksResponse:
    checks: list[tuple[str, str, str, int]] = []
    vm_results: list[VMHealthResult] = []
    service_results: list[ServiceHealthResult] = []

    vm_health_check = vm.health_check
    if vm_health_check and (vm_health_check.script.strip() or vm_health_check.script_id):
        script = _render_script(_health_check_script(vm_health_check), vm_health_check.variables, {})
        checks.append((VM_CHECK_NAME, ".", script, vm_health_check.timeout_seconds))
    else:
        vm_results.append(_vm_health_result(site, vm_name, "unknown", checked_at=checked_at))

    for service_name, service in vm.services.items():
        health_check = service.health_check
        if not health_check or not (health_check.script.strip() or health_check.script_id):
            service_results.append(_health_result(site, vm_name, service_name, "unknown", checked_at=checked_at))
            continue
        script = _render_script(_health_check_script(health_check), health_check.variables, {})
        checks.append((service_name, service.location or ".", script, health_check.timeout_seconds))

    parsed = (
        {
            check_name: ParsedHealthCheck("unhealthy", error=connection_error)
            for check_name, _location, _script, _timeout_seconds in checks
        }
        if connection_error
        else _run_vm_health_checks(vm, checks, jump_vm)
    )
    if VM_CHECK_NAME in parsed:
        result = parsed[VM_CHECK_NAME]
        vm_results.append(
            _vm_health_result(
                site,
                vm_name,
                result.status,
                checked_at=checked_at,
                exit_code=result.exit_code,
                duration_seconds=result.duration_seconds,
                output=result.output,
                error=result.error,
            )
        )
    for service_name in vm.services:
        result = parsed.get(service_name)
        if result is None:
            continue
        service_results.append(
            _health_result(
                site,
                vm_name,
                service_name,
                result.status,
                checked_at=checked_at,
                exit_code=result.exit_code,
                duration_seconds=result.duration_seconds,
                output=result.output,
                error=result.error,
            )
        )

    return HealthChecksResponse(vms=vm_results, services=service_results)


def run_vm_health_checks(site: str, vm_name: str) -> HealthChecksResponse:
    config = load_config(site)
    vm = config.vms[vm_name]
    try:
        jump_vm = load_jump_vm(site, vm, config)
    except (FileNotFoundError, KeyError, ValueError) as exc:
        return _run_named_vm_health_checks(site, vm_name, vm, _now_iso(), connection_error=str(exc))
    return _run_named_vm_health_checks(site, vm_name, vm, _now_iso(), jump_vm)


def run_site_health_checks(site: str) -> HealthChecksResponse:
    config = load_config(site)
    checked_at = _now_iso()
    vm_results: list[VMHealthResult] = []
    service_results: list[ServiceHealthResult] = []

    for vm_name, vm in config.vms.items():
        try:
            jump_vm = load_jump_vm(site, vm, config)
        except (FileNotFoundError, KeyError, ValueError) as exc:
            response = _run_named_vm_health_checks(
                site,
                vm_name,
                vm,
                checked_at,
                connection_error=str(exc),
            )
        else:
            response = _run_named_vm_health_checks(site, vm_name, vm, checked_at, jump_vm)
        vm_results.extend(response.vms)
        service_results.extend(response.services)

    return HealthChecksResponse(vms=vm_results, services=service_results)

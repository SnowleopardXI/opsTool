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

import asyncio
import contextlib
import queue as thread_queue
import re
import shlex
import threading
import time
from dataclasses import dataclass
from typing import Any, Dict, Optional

from fastapi import WebSocket, WebSocketDisconnect

from .connection_debug import (
    close_connections_for_owner,
    register_connection,
    unregister_connection,
    update_connection,
)
from .config_store import load_config, load_scripts, load_ssh_config
from .jump_hosts import load_jump_vm
from .ssh_client import open_ssh_client


Message = Dict[str, Any]
SUDO_PROMPT_RE = re.compile(r"(?i)(\[sudo\]\s*)?password(?:\s+for\s+\S+)?\s*:")
VARIABLE_RE = re.compile(r"\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}")
ANSI_ESCAPE_RE = re.compile(r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\))")
CONTROL_CHARACTER_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
ERROR_INFO_BLOCK_RE = re.compile(
    r"^[ \t]*\[ Error info \][ \t]*\n(?P<details>.*?)(?=^[ \t]*\[ Solution \][ \t]*$|\Z)",
    re.MULTILINE | re.DOTALL,
)
DEFAULT_PTY_WIDTH = 160
DEFAULT_PTY_HEIGHT = 48
REMOTE_ERROR_OUTPUT_LIMIT = 1600
REMOTE_OUTPUT_BUFFER_LIMIT = REMOTE_ERROR_OUTPUT_LIMIT * 2
INTERACTIVE_POLL_INTERVAL_SECONDS = 0.01
INTERACTIVE_RESPONSE_WINDOW_SECONDS = 0.15


@dataclass
class StreamResult:
    success: bool
    exit_code: Optional[int] = None
    error: str = ""
    client_disconnected: bool = False
    client_closed: bool = False
    user_cancelled: bool = False


def _interactive_poll_delay(configured_interval: float, responsive_until: float, now: float) -> float:
    if now < responsive_until:
        return min(configured_interval, INTERACTIVE_POLL_INTERVAL_SECONDS)
    return configured_interval


def _is_abnormal_websocket_disconnect(error: WebSocketDisconnect) -> bool:
    return error.code not in {1000, 1001}


def _shared_script_body(script_id: str) -> str:
    scripts = load_scripts().scripts
    for script in scripts:
        if script.id == script_id:
            return script.body
    raise KeyError(f"shared script '{script_id}' not found")


def _remote_exit_error(exit_code: int, output: str) -> str:
    cleaned_output = ANSI_ESCAPE_RE.sub("", output)
    cleaned_output = cleaned_output.replace("\r\n", "\n").replace("\r", "\n")
    cleaned_output = CONTROL_CHARACTER_RE.sub("", cleaned_output).strip()
    error_info_matches = list(ERROR_INFO_BLOCK_RE.finditer(cleaned_output))
    if not error_info_matches:
        return f"Remote command exited with code {exit_code}."

    details = error_info_matches[-1].group("details").strip()
    details = "\n".join(line[2:] if line.startswith("  ") else line for line in details.splitlines())
    error_info = f"[ Error info ]\n{details}" if details else "[ Error info ]"
    if len(error_info) > REMOTE_ERROR_OUTPUT_LIMIT:
        error_info = f"[ Error info ]\n[earlier details truncated]\n{error_info[-REMOTE_ERROR_OUTPUT_LIMIT:]}"

    return error_info


def _action_script(action: Any) -> str:
    if isinstance(action, str):
        return action
    script_id = getattr(action, "script_id", None)
    if isinstance(script_id, str) and script_id.strip():
        return _shared_script_body(script_id.strip())
    return getattr(action, "script", "")


def _action_variables(action: Any) -> Dict[str, str]:
    if isinstance(action, str):
        return {}
    return dict(getattr(action, "variables", {}) or {})


def _render_script(script: str, defaults: Dict[str, str], values: Dict[str, str]) -> str:
    merged = {**defaults, **values}

    def replace(match: re.Match[str]) -> str:
        value = merged.get(match.group(1), "")
        return shlex.quote(str(value))

    return VARIABLE_RE.sub(replace, script)


def _build_action_script(action: Any, variables: Dict[str, str]) -> str:
    return _render_script(_action_script(action), _action_variables(action), variables)


def _build_command(location: str, script: str, use_sudo: bool = False) -> str:
    command = f"cd {shlex.quote(location or '.')} && bash -lc {shlex.quote(script)}"
    if not use_sudo:
        return command
    return f"sudo -S -- sh -c {shlex.quote(command)}"


def _contains_sudo_prompt(buffer: str) -> bool:
    return bool(SUDO_PROMPT_RE.search(buffer[-500:]))


def _maybe_send_sudo_password(channel: Any, vm: Any, recent_output: str, prompt_count: int, publish) -> int:
    matches = SUDO_PROMPT_RE.findall(recent_output)
    if len(matches) <= prompt_count:
        return prompt_count
    if not vm.password:
        publish({"type": "meta", "message": "sudo password prompt detected, but VM password is not configured"})
        return len(matches)
    for _ in range(len(matches) - prompt_count):
        channel.send(f"{vm.password}\n")
    publish({"type": "meta", "message": "sent sudo password"})
    return len(matches)


async def stream_action(
    websocket: WebSocket,
    site: str,
    vm_name: str,
    service_name: str,
    action_name: str,
    variables: Optional[Dict[str, str]] = None,
    reveal_command: bool = True,
    stop_event: Optional[threading.Event] = None,
    owner_user_id: Optional[int] = None,
) -> StreamResult:
    config = load_config(site)
    vm = config.vms[vm_name]
    jump_vm = load_jump_vm(site, vm, config)
    service = vm.services[service_name]
    action = service.actions[action_name]
    location = service.location or "."
    script = _build_action_script(action, variables or {})
    use_sudo = bool(service.use_sudo)
    command = _build_command(location, script, use_sudo)
    ssh_settings = load_ssh_config()

    loop = asyncio.get_running_loop()
    queue: asyncio.Queue[Message] = asyncio.Queue()
    input_queue: thread_queue.Queue[str] = thread_queue.Queue()
    resize_queue: thread_queue.Queue[tuple[int, int]] = thread_queue.Queue()
    interrupt_event = threading.Event()
    io_wakeup_event = threading.Event()
    user_cancelled_event = threading.Event()
    client_closed_event = threading.Event()
    force_stop_event = stop_event or threading.Event()
    client_disconnected_event = threading.Event()
    channel_ref: dict[str, Any] = {"channel": None, "client": None}

    def close_debug_connection() -> None:
        force_stop_event.set()
        io_wakeup_event.set()
        channel = channel_ref.get("channel")
        client = channel_ref.get("client")
        if channel is not None:
            with contextlib.suppress(Exception):
                channel.close()
        if client is not None:
            with contextlib.suppress(Exception):
                client.close()

    debug_connection_id = register_connection(
        kind="action",
        site=site,
        vm_name=vm_name,
        service=service_name,
        action=action_name,
        user=vm.user,
        host=vm.ip,
        port=vm.port,
        state="connecting",
        owner_user_id=owner_user_id,
        message="opening SSH connection",
        close_callback=close_debug_connection,
    )

    def publish(message: Message) -> None:
        loop.call_soon_threadsafe(queue.put_nowait, message)

    def publish_connect_progress(message: str) -> None:
        update_connection(debug_connection_id, message=message)
        publish({"type": "meta", "message": message if reveal_command else "updating SSH connection"})

    def run_remote_command() -> StreamResult:
        client = None
        channel = None
        exit_code = None
        try:
            if reveal_command:
                publish({"type": "command", "location": location, "script": script, "use_sudo": use_sudo})
                publish({"type": "meta", "message": f"connecting to {vm.user}@{vm.ip}:{vm.port}"})
            else:
                publish({"type": "meta", "message": "action command is hidden in standard mode"})
                publish({"type": "meta", "message": "connecting to selected VM"})
            client = open_ssh_client(vm, publish_connect_progress, jump_vm=jump_vm)
            channel_ref["client"] = client

            if force_stop_event.is_set():
                publish({"type": "meta", "message": "connection closed before command started"})
                return StreamResult(success=False, error="Action stopped before the command started.")

            transport = client.get_transport()
            if transport is None:
                raise RuntimeError("SSH transport is not available")

            update_connection(debug_connection_id, state="opening", message="opening SSH channel")
            publish({"type": "meta", "message": "opening SSH channel"})
            channel = transport.open_session(timeout=ssh_settings.channel_open_timeout_seconds)
            channel_ref["channel"] = channel
            channel.settimeout(ssh_settings.channel_request_timeout_seconds)
            channel.get_pty(width=DEFAULT_PTY_WIDTH, height=DEFAULT_PTY_HEIGHT)
            publish({"type": "meta", "message": "executing action command"})
            update_connection(debug_connection_id, state="opening", message="sending SSH exec request")
            channel.exec_command(command)
            channel.settimeout(ssh_settings.channel_io_timeout_seconds)
            update_connection(debug_connection_id, state="running", message="command running")

            recent_output = ""
            remote_output = ""
            sudo_prompt_count = 0
            responsive_until = 0.0

            while True:
                emitted = False
                if force_stop_event.is_set():
                    publish({"type": "meta", "message": "force stopping SSH channel"})
                    channel.close()
                    return StreamResult(success=False, error="Action was stopped before completion.")
                pending_input: list[str] = []
                while True:
                    try:
                        pending_input.append(input_queue.get_nowait())
                    except thread_queue.Empty:
                        break
                if pending_input:
                    channel.sendall("".join(pending_input))
                    responsive_until = time.monotonic() + INTERACTIVE_RESPONSE_WINDOW_SECONDS
                while True:
                    try:
                        cols, rows = resize_queue.get_nowait()
                    except thread_queue.Empty:
                        break
                    channel.resize_pty(width=cols, height=rows)
                if interrupt_event.is_set():
                    channel.send("\x03")
                    publish({"type": "meta", "message": "sent Ctrl+C"})
                    interrupt_event.clear()
                if channel.recv_ready():
                    data = channel.recv(4096).decode(errors="replace")
                    publish({"type": "stdout", "data": data})
                    recent_output = (recent_output + data)[-500:]
                    remote_output = (remote_output + data)[-REMOTE_OUTPUT_BUFFER_LIMIT:]
                    sudo_prompt_count = _maybe_send_sudo_password(channel, vm, recent_output, sudo_prompt_count, publish)
                    emitted = True
                if channel.recv_stderr_ready():
                    data = channel.recv_stderr(4096).decode(errors="replace")
                    publish({"type": "stderr", "data": data})
                    recent_output = (recent_output + data)[-500:]
                    remote_output = (remote_output + data)[-REMOTE_OUTPUT_BUFFER_LIMIT:]
                    sudo_prompt_count = _maybe_send_sudo_password(channel, vm, recent_output, sudo_prompt_count, publish)
                    emitted = True
                if channel.exit_status_ready():
                    while channel.recv_ready():
                        data = channel.recv(4096).decode(errors="replace")
                        publish({"type": "stdout", "data": data})
                        remote_output = (remote_output + data)[-REMOTE_OUTPUT_BUFFER_LIMIT:]
                    while channel.recv_stderr_ready():
                        data = channel.recv_stderr(4096).decode(errors="replace")
                        publish({"type": "stderr", "data": data})
                        remote_output = (remote_output + data)[-REMOTE_OUTPUT_BUFFER_LIMIT:]
                    exit_code = channel.recv_exit_status()
                    publish({"type": "exit", "code": exit_code})
                    break
                if not emitted:
                    io_wakeup_event.wait(_interactive_poll_delay(
                        ssh_settings.poll_interval_seconds,
                        responsive_until,
                        time.monotonic(),
                    ))
                    io_wakeup_event.clear()
            return StreamResult(
                success=exit_code == 0,
                exit_code=exit_code,
                error="" if exit_code == 0 else _remote_exit_error(exit_code, remote_output),
            )
        except Exception as exc:
            update_connection(debug_connection_id, state="error", message=str(exc))
            publish({"type": "error", "message": str(exc)})
            return StreamResult(success=False, error=str(exc))
        finally:
            if channel is not None and not channel.closed:
                channel.close()
            if client is not None:
                client.close()
            unregister_connection(debug_connection_id)
            publish({"type": "done"})

    worker = asyncio.to_thread(run_remote_command)
    task = asyncio.create_task(worker)

    async def receive_control_messages() -> None:
        try:
            while not task.done():
                message = await websocket.receive_json()
                if message.get("type") == "interrupt":
                    user_cancelled_event.set()
                    interrupt_event.set()
                    io_wakeup_event.set()
                elif message.get("type") == "force_stop":
                    client_closed_event.set()
                    force_stop_event.set()
                    io_wakeup_event.set()
                elif message.get("type") == "client_close":
                    client_closed_event.set()
                    force_stop_event.set()
                    io_wakeup_event.set()
                elif message.get("type") == "terminate_user_connections" and owner_user_id is not None:
                    close_connections_for_owner(owner_user_id)
                elif message.get("type") == "input":
                    data = message.get("data")
                    if isinstance(data, str):
                        if "\x03" in data:
                            user_cancelled_event.set()
                        input_queue.put(data)
                        io_wakeup_event.set()
                elif message.get("type") == "resize":
                    cols = message.get("cols")
                    rows = message.get("rows")
                    if isinstance(cols, int) and isinstance(rows, int) and cols > 0 and rows > 0:
                        resize_queue.put((cols, rows))
                        io_wakeup_event.set()
        except WebSocketDisconnect as error:
            if not client_closed_event.is_set():
                if _is_abnormal_websocket_disconnect(error):
                    client_disconnected_event.set()
                else:
                    client_closed_event.set()
            force_stop_event.set()
            io_wakeup_event.set()
        except RuntimeError:
            if not client_closed_event.is_set():
                client_disconnected_event.set()
            force_stop_event.set()
            io_wakeup_event.set()

    receiver_task = asyncio.create_task(receive_control_messages())
    try:
        while True:
            message = await queue.get()
            try:
                await websocket.send_json(message)
            except WebSocketDisconnect as error:
                if not client_closed_event.is_set():
                    if _is_abnormal_websocket_disconnect(error):
                        client_disconnected_event.set()
                    else:
                        client_closed_event.set()
                force_stop_event.set()
                break
            except RuntimeError:
                if not client_closed_event.is_set():
                    client_disconnected_event.set()
                force_stop_event.set()
                break
            if message.get("type") == "done":
                break
    finally:
        receiver_task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await receiver_task
        result = await task
    result.client_closed = client_closed_event.is_set()
    result.client_disconnected = client_disconnected_event.is_set() and not result.client_closed
    result.user_cancelled = user_cancelled_event.is_set()
    return result


async def stream_service_shell(
    websocket: WebSocket,
    site: str,
    vm_name: str,
    service_name: str,
    stop_event: Optional[threading.Event] = None,
    owner_user_id: Optional[int] = None,
) -> StreamResult:
    config = load_config(site)
    vm = config.vms[vm_name]
    service = vm.services[service_name]
    location = service.location or "."
    jump_vm = load_jump_vm(site, vm, config)

    return await _stream_shell(
        websocket,
        vm,
        location,
        site,
        vm_name,
        service_name,
        stop_event,
        owner_user_id,
        jump_vm,
    )


async def stream_vm_shell(
    websocket: WebSocket,
    site: str,
    vm_name: str,
    stop_event: Optional[threading.Event] = None,
    owner_user_id: Optional[int] = None,
) -> StreamResult:
    config = load_config(site)
    vm = config.vms[vm_name]
    jump_vm = load_jump_vm(site, vm, config)

    return await _stream_shell(websocket, vm, None, site, vm_name, None, stop_event, owner_user_id, jump_vm)


async def _stream_shell(
    websocket: WebSocket,
    vm: Any,
    location: Optional[str],
    site: str,
    vm_name: str,
    service_name: Optional[str],
    stop_event: Optional[threading.Event],
    owner_user_id: Optional[int],
    jump_vm: Optional[VMConfig],
) -> StreamResult:
    shell_location = location or ""
    ssh_settings = load_ssh_config()

    loop = asyncio.get_running_loop()
    queue: asyncio.Queue[Message] = asyncio.Queue()
    input_queue: thread_queue.Queue[str] = thread_queue.Queue()
    resize_queue: thread_queue.Queue[tuple[int, int]] = thread_queue.Queue()
    interrupt_event = threading.Event()
    io_wakeup_event = threading.Event()
    client_closed_event = threading.Event()
    force_stop_event = stop_event or threading.Event()
    client_disconnected_event = threading.Event()
    channel_ref: dict[str, Any] = {"channel": None, "client": None}

    def close_debug_connection() -> None:
        force_stop_event.set()
        io_wakeup_event.set()
        channel = channel_ref.get("channel")
        client = channel_ref.get("client")
        if channel is not None:
            with contextlib.suppress(Exception):
                channel.close()
        if client is not None:
            with contextlib.suppress(Exception):
                client.close()

    debug_connection_id = register_connection(
        kind="service-shell" if shell_location else "vm-shell",
        site=site,
        vm_name=vm_name,
        service=service_name,
        user=vm.user,
        host=vm.ip,
        port=vm.port,
        state="connecting",
        owner_user_id=owner_user_id,
        message="opening SSH connection",
        close_callback=close_debug_connection,
    )

    def publish(message: Message) -> None:
        loop.call_soon_threadsafe(queue.put_nowait, message)

    def publish_connect_progress(message: str) -> None:
        update_connection(debug_connection_id, message=message)
        publish({"type": "meta", "message": message})

    def run_remote_shell() -> StreamResult:
        client = None
        channel = None
        shell_started = False
        try:
            publish({"type": "meta", "message": f"connecting to {vm.user}@{vm.ip}:{vm.port}"})
            client = open_ssh_client(vm, publish_connect_progress, jump_vm=jump_vm)
            channel_ref["client"] = client

            if force_stop_event.is_set():
                publish({"type": "meta", "message": "connection closed before shell started"})
                return StreamResult(success=False, error="Shell stopped before the connection was ready.")

            transport = client.get_transport()
            if transport is None:
                raise RuntimeError("SSH transport is not available")

            update_connection(debug_connection_id, state="opening", message="opening SSH channel")
            publish({"type": "meta", "message": "opening SSH channel"})
            channel = transport.open_session(timeout=ssh_settings.channel_open_timeout_seconds)
            channel_ref["channel"] = channel
            channel.settimeout(ssh_settings.channel_request_timeout_seconds)
            channel.get_pty(width=DEFAULT_PTY_WIDTH, height=DEFAULT_PTY_HEIGHT)
            publish({"type": "meta", "message": "invoking interactive shell"})
            channel.invoke_shell()
            shell_started = True
            channel.settimeout(ssh_settings.channel_io_timeout_seconds)
            update_connection(debug_connection_id, state="running", message="shell running")
            if shell_location:
                channel.send(f"cd {shlex.quote(shell_location)}\n")
                publish({"type": "meta", "message": f"connected shell in {shell_location}"})
            else:
                publish({"type": "meta", "message": "connected VM shell"})

            responsive_until = 0.0
            while True:
                emitted = False
                if force_stop_event.is_set():
                    publish({"type": "meta", "message": "force stopping SSH shell"})
                    channel.close()
                    break
                pending_input: list[str] = []
                while True:
                    try:
                        pending_input.append(input_queue.get_nowait())
                    except thread_queue.Empty:
                        break
                if pending_input:
                    channel.sendall("".join(pending_input))
                    responsive_until = time.monotonic() + INTERACTIVE_RESPONSE_WINDOW_SECONDS
                while True:
                    try:
                        cols, rows = resize_queue.get_nowait()
                    except thread_queue.Empty:
                        break
                    channel.resize_pty(width=cols, height=rows)
                if interrupt_event.is_set():
                    channel.send("\x03")
                    publish({"type": "meta", "message": "sent Ctrl+C"})
                    interrupt_event.clear()
                if channel.recv_ready():
                    publish({"type": "stdout", "data": channel.recv(4096).decode(errors="replace")})
                    emitted = True
                if channel.recv_stderr_ready():
                    publish({"type": "stderr", "data": channel.recv_stderr(4096).decode(errors="replace")})
                    emitted = True
                if channel.closed or channel.exit_status_ready():
                    while channel.recv_ready():
                        publish({"type": "stdout", "data": channel.recv(4096).decode(errors="replace")})
                    while channel.recv_stderr_ready():
                        publish({"type": "stderr", "data": channel.recv_stderr(4096).decode(errors="replace")})
                    break
                if not emitted:
                    io_wakeup_event.wait(_interactive_poll_delay(
                        ssh_settings.poll_interval_seconds,
                        responsive_until,
                        time.monotonic(),
                    ))
                    io_wakeup_event.clear()
            return StreamResult(
                success=shell_started,
                error="" if shell_started else "Shell ended before it was ready.",
            )
        except Exception as exc:
            update_connection(debug_connection_id, state="error", message=str(exc))
            publish({"type": "error", "message": str(exc)})
            return StreamResult(success=False, error=str(exc))
        finally:
            if channel is not None and not channel.closed:
                channel.close()
            if client is not None:
                client.close()
            unregister_connection(debug_connection_id)
            publish({"type": "done"})

    worker = asyncio.to_thread(run_remote_shell)
    task = asyncio.create_task(worker)

    async def receive_control_messages() -> None:
        try:
            while not task.done():
                message = await websocket.receive_json()
                if message.get("type") == "interrupt":
                    interrupt_event.set()
                    io_wakeup_event.set()
                elif message.get("type") == "force_stop":
                    client_closed_event.set()
                    force_stop_event.set()
                    io_wakeup_event.set()
                elif message.get("type") == "client_close":
                    client_closed_event.set()
                    force_stop_event.set()
                    io_wakeup_event.set()
                elif message.get("type") == "terminate_user_connections" and owner_user_id is not None:
                    close_connections_for_owner(owner_user_id)
                elif message.get("type") == "input":
                    data = message.get("data")
                    if isinstance(data, str):
                        input_queue.put(data)
                        io_wakeup_event.set()
                elif message.get("type") == "resize":
                    cols = message.get("cols")
                    rows = message.get("rows")
                    if isinstance(cols, int) and isinstance(rows, int) and cols > 0 and rows > 0:
                        resize_queue.put((cols, rows))
                        io_wakeup_event.set()
        except WebSocketDisconnect as error:
            if not client_closed_event.is_set():
                if _is_abnormal_websocket_disconnect(error):
                    client_disconnected_event.set()
                else:
                    client_closed_event.set()
            force_stop_event.set()
            io_wakeup_event.set()
        except RuntimeError:
            if not client_closed_event.is_set():
                client_disconnected_event.set()
            force_stop_event.set()
            io_wakeup_event.set()

    receiver_task = asyncio.create_task(receive_control_messages())
    try:
        while True:
            message = await queue.get()
            try:
                await websocket.send_json(message)
            except WebSocketDisconnect as error:
                if not client_closed_event.is_set():
                    if _is_abnormal_websocket_disconnect(error):
                        client_disconnected_event.set()
                    else:
                        client_closed_event.set()
                force_stop_event.set()
                break
            except RuntimeError:
                if not client_closed_event.is_set():
                    client_disconnected_event.set()
                force_stop_event.set()
                break
            if message.get("type") == "done":
                break
    finally:
        receiver_task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await receiver_task
        result = await task
    result.client_closed = client_closed_event.is_set()
    result.client_disconnected = client_disconnected_event.is_set() and not result.client_closed
    return result

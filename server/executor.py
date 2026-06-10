from __future__ import annotations

import asyncio
import contextlib
import queue as thread_queue
import re
import shlex
import threading
import time
from typing import Any, Dict, Optional

from fastapi import WebSocket, WebSocketDisconnect

from .config_store import load_config
from .ssh_client import open_ssh_client


Message = Dict[str, Any]
SUDO_PROMPT_RE = re.compile(r"(?i)(\[sudo\]\s*)?password(?:\s+for\s+\S+)?\s*:")
VARIABLE_RE = re.compile(r"\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}")
DEFAULT_PTY_WIDTH = 160
DEFAULT_PTY_HEIGHT = 48


def _action_script(action: Any) -> str:
    if isinstance(action, str):
        return action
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
    if use_sudo:
        return f"sudo -S -p '' -- sh -lc {shlex.quote(command)}"
    return command


def _contains_sudo_prompt(buffer: str) -> bool:
    return bool(SUDO_PROMPT_RE.search(buffer[-500:]))


async def stream_action(
    websocket: WebSocket,
    site: str,
    vm_name: str,
    service_name: str,
    action_name: str,
    variables: Optional[Dict[str, str]] = None,
) -> None:
    config = load_config(site)
    vm = config.vms[vm_name]
    service = vm.services[service_name]
    action = service.actions[action_name]
    location = service.location or "."
    script = _build_action_script(action, variables or {})
    use_sudo = bool(service.use_sudo)
    command = _build_command(location, script, use_sudo)

    loop = asyncio.get_running_loop()
    queue: asyncio.Queue[Message] = asyncio.Queue()
    input_queue: thread_queue.Queue[str] = thread_queue.Queue()
    resize_queue: thread_queue.Queue[tuple[int, int]] = thread_queue.Queue()
    interrupt_event = threading.Event()
    force_stop_event = threading.Event()

    def publish(message: Message) -> None:
        loop.call_soon_threadsafe(queue.put_nowait, message)

    def run_remote_command() -> None:
        client = None
        channel = None
        try:
            publish({"type": "command", "location": location, "script": script, "use_sudo": use_sudo})
            publish({"type": "meta", "message": f"connecting to {vm.user}@{vm.ip}:{vm.port}"})
            client = open_ssh_client(vm)

            transport = client.get_transport()
            if transport is None:
                raise RuntimeError("SSH transport is not available")

            channel = transport.open_session()
            channel.get_pty(width=DEFAULT_PTY_WIDTH, height=DEFAULT_PTY_HEIGHT)
            channel.exec_command(command)

            recent_output = ""
            sudo_password_sent = False

            while True:
                emitted = False
                if force_stop_event.is_set():
                    publish({"type": "meta", "message": "force stopping SSH channel"})
                    channel.close()
                    break
                while True:
                    try:
                        data = input_queue.get_nowait()
                    except thread_queue.Empty:
                        break
                    channel.send(data)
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
                    if vm.password and not sudo_password_sent and _contains_sudo_prompt(recent_output):
                        channel.send(f"{vm.password}\n")
                        sudo_password_sent = True
                    emitted = True
                if channel.recv_stderr_ready():
                    data = channel.recv_stderr(4096).decode(errors="replace")
                    publish({"type": "stderr", "data": data})
                    recent_output = (recent_output + data)[-500:]
                    if vm.password and not sudo_password_sent and _contains_sudo_prompt(recent_output):
                        channel.send(f"{vm.password}\n")
                        sudo_password_sent = True
                    emitted = True
                if channel.exit_status_ready():
                    while channel.recv_ready():
                        publish({"type": "stdout", "data": channel.recv(4096).decode(errors="replace")})
                    while channel.recv_stderr_ready():
                        publish({"type": "stderr", "data": channel.recv_stderr(4096).decode(errors="replace")})
                    publish({"type": "exit", "code": channel.recv_exit_status()})
                    break
                if not emitted:
                    time.sleep(0.1)
        except Exception as exc:
            publish({"type": "error", "message": str(exc)})
        finally:
            if channel is not None and not channel.closed:
                channel.close()
            if client is not None:
                client.close()
            publish({"type": "done"})

    worker = asyncio.to_thread(run_remote_command)
    task = asyncio.create_task(worker)

    async def receive_control_messages() -> None:
        try:
            while not task.done():
                message = await websocket.receive_json()
                if message.get("type") == "interrupt":
                    interrupt_event.set()
                elif message.get("type") == "force_stop":
                    force_stop_event.set()
                elif message.get("type") == "input":
                    data = message.get("data")
                    if isinstance(data, str):
                        input_queue.put(data)
                elif message.get("type") == "resize":
                    cols = message.get("cols")
                    rows = message.get("rows")
                    if isinstance(cols, int) and isinstance(rows, int) and cols > 0 and rows > 0:
                        resize_queue.put((cols, rows))
        except (WebSocketDisconnect, RuntimeError):
            force_stop_event.set()

    receiver_task = asyncio.create_task(receive_control_messages())
    try:
        while True:
            message = await queue.get()
            try:
                await websocket.send_json(message)
            except (WebSocketDisconnect, RuntimeError):
                force_stop_event.set()
                break
            if message.get("type") == "done":
                break
    finally:
        receiver_task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await receiver_task
        await task


async def stream_service_shell(websocket: WebSocket, site: str, vm_name: str, service_name: str) -> None:
    config = load_config(site)
    vm = config.vms[vm_name]
    service = vm.services[service_name]
    location = service.location or "."

    await _stream_shell(websocket, vm, location)


async def stream_vm_shell(websocket: WebSocket, site: str, vm_name: str) -> None:
    config = load_config(site)
    vm = config.vms[vm_name]

    await _stream_shell(websocket, vm, None)


async def _stream_shell(websocket: WebSocket, vm: Any, location: Optional[str]) -> None:
    shell_location = location or ""

    loop = asyncio.get_running_loop()
    queue: asyncio.Queue[Message] = asyncio.Queue()
    input_queue: thread_queue.Queue[str] = thread_queue.Queue()
    resize_queue: thread_queue.Queue[tuple[int, int]] = thread_queue.Queue()
    interrupt_event = threading.Event()
    force_stop_event = threading.Event()

    def publish(message: Message) -> None:
        loop.call_soon_threadsafe(queue.put_nowait, message)

    def run_remote_shell() -> None:
        client = None
        channel = None
        try:
            publish({"type": "meta", "message": f"connecting to {vm.user}@{vm.ip}:{vm.port}"})
            client = open_ssh_client(vm)

            transport = client.get_transport()
            if transport is None:
                raise RuntimeError("SSH transport is not available")

            channel = transport.open_session()
            channel.get_pty(width=DEFAULT_PTY_WIDTH, height=DEFAULT_PTY_HEIGHT)
            channel.invoke_shell()
            if shell_location:
                channel.send(f"cd {shlex.quote(shell_location)}\n")
                publish({"type": "meta", "message": f"connected shell in {shell_location}"})
            else:
                publish({"type": "meta", "message": "connected VM shell"})

            while True:
                emitted = False
                if force_stop_event.is_set():
                    publish({"type": "meta", "message": "force stopping SSH shell"})
                    channel.close()
                    break
                while True:
                    try:
                        data = input_queue.get_nowait()
                    except thread_queue.Empty:
                        break
                    channel.send(data)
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
                    time.sleep(0.1)
        except Exception as exc:
            publish({"type": "error", "message": str(exc)})
        finally:
            if channel is not None and not channel.closed:
                channel.close()
            if client is not None:
                client.close()
            publish({"type": "done"})

    worker = asyncio.to_thread(run_remote_shell)
    task = asyncio.create_task(worker)

    async def receive_control_messages() -> None:
        try:
            while not task.done():
                message = await websocket.receive_json()
                if message.get("type") == "interrupt":
                    interrupt_event.set()
                elif message.get("type") == "force_stop":
                    force_stop_event.set()
                elif message.get("type") == "input":
                    data = message.get("data")
                    if isinstance(data, str):
                        input_queue.put(data)
                elif message.get("type") == "resize":
                    cols = message.get("cols")
                    rows = message.get("rows")
                    if isinstance(cols, int) and isinstance(rows, int) and cols > 0 and rows > 0:
                        resize_queue.put((cols, rows))
        except (WebSocketDisconnect, RuntimeError):
            force_stop_event.set()

    receiver_task = asyncio.create_task(receive_control_messages())
    try:
        while True:
            message = await queue.get()
            try:
                await websocket.send_json(message)
            except (WebSocketDisconnect, RuntimeError):
                force_stop_event.set()
                break
            if message.get("type") == "done":
                break
    finally:
        receiver_task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await receiver_task
        await task

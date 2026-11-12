from __future__ import annotations

import base64
import unittest
from unittest.mock import AsyncMock, Mock, patch

from server import connection_debug, connection_exports, sftp_pool
from server.models import VMConfig
from tests.factories import make_vm


class ConnectionExportTests(unittest.TestCase):
    def test_export_stem_removes_unsafe_filename_characters(self) -> None:
        self.assertEqual(connection_exports.safe_export_stem("Lab / East", "vm #1"), "Lab-East-vm-1")
        self.assertEqual(connection_exports.safe_export_stem("///", "###"), "vm")

    def test_connection_info_reports_methods_without_secret_values(self) -> None:
        vm = make_vm(ip="2001:db8::1", key="-----BEGIN PRIVATE KEY-----\nkey", putty_key=None)
        info = connection_exports.connection_info("Lab East", "vm 1", vm)
        self.assertEqual(info.uri, "ssh://ops@[2001:db8::1]:22")
        self.assertEqual(info.authentication_methods, ["private_key", "password"])
        self.assertEqual(info.key_formats, ["openssh"])
        self.assertNotIn("secret", info.model_dump_json())

    def test_connection_scripts_quote_target_and_forward_arguments(self) -> None:
        vm = make_vm(user="ops user", ip="host name")
        openssh = connection_exports.connection_script("lab", "vm", vm, "openssh")
        putty = connection_exports.connection_script("lab", "vm", vm, "putty")
        self.assertIn("exec ssh", openssh)
        self.assertIn('"$@"', openssh)
        self.assertIn("putty.exe -ssh", putty)
        with self.assertRaises(connection_exports.ConnectionExportError):
            connection_exports.connection_script("lab", "vm", vm, "unknown")

    def test_private_key_export_accepts_inline_and_base64_content(self) -> None:
        key = "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n"
        self.assertEqual(connection_exports.private_key_export(make_vm(key=key), "openssh"), key)
        encoded = base64.b64encode(key.encode()).decode()
        self.assertEqual(connection_exports.private_key_export(make_vm(key=encoded), "openssh"), key)
        with self.assertRaises(connection_exports.ConnectionExportError):
            connection_exports.private_key_export(make_vm(key=None), "openssh")


class ConnectionDebugTests(unittest.TestCase):
    def tearDown(self) -> None:
        with connection_debug._lock:
            connection_debug._connections.clear()

    def test_register_update_list_close_and_unregister(self) -> None:
        close_callback = Mock()
        connection_id = connection_debug.register_connection(
            kind="action",
            site="lab",
            vm_name="vm1",
            user="ops",
            host="10.0.0.1",
            port=22,
            state="connecting",
            close_callback=close_callback,
        )
        connection_debug.update_connection(connection_id, state="running", message="ready")
        item = connection_debug.list_connections()[0]
        self.assertEqual((item["state"], item["message"]), ("running", "ready"))
        self.assertTrue(connection_debug.close_connection(connection_id))
        close_callback.assert_called_once_with()
        connection_debug.unregister_connection(connection_id)
        self.assertEqual(connection_debug.list_connections(), [])

    def test_close_all_counts_connections_even_without_callbacks(self) -> None:
        for vm_name in ("vm1", "vm2"):
            connection_debug.register_connection(
                kind="shell", site="lab", vm_name=vm_name, user="ops", host="host", port=22, state="running"
            )
        self.assertEqual(connection_debug.close_all_connections(), 2)

    def test_close_connections_for_owner_only_closes_matching_user(self) -> None:
        owner_callback = Mock()
        other_callback = Mock()
        connection_debug.register_connection(
            kind="shell",
            site="lab",
            vm_name="vm1",
            user="ops",
            host="host",
            port=22,
            state="running",
            owner_user_id=7,
            close_callback=owner_callback,
        )
        connection_debug.register_connection(
            kind="action",
            site="lab",
            vm_name="vm2",
            user="ops",
            host="host",
            port=22,
            state="running",
            owner_user_id=8,
            close_callback=other_callback,
        )

        self.assertEqual(connection_debug.close_connections_for_owner(7), 1)
        owner_callback.assert_called_once_with()
        other_callback.assert_not_called()


class SftpPoolTests(unittest.TestCase):
    def tearDown(self) -> None:
        sftp_pool.close_sftp_pool()

    def test_invalid_pool_close_is_safe(self) -> None:
        self.assertFalse(sftp_pool.close_sftp_pool_connection("%%%"))

    def test_pool_connection_closes_by_opaque_id(self) -> None:
        key = sftp_pool._connection_key("session-hash", "lab", "vm1")
        connection = sftp_pool.PooledSftpConnection(
            signature=sftp_pool._vm_signature(make_vm()),
            client=Mock(),
        )
        with sftp_pool._pool_lock:
            sftp_pool._connections[key] = connection
            sftp_pool._connection_locks[key] = sftp_pool.threading.Lock()

        self.assertNotIn("session-hash", connection.id)
        self.assertTrue(sftp_pool.close_sftp_pool_connection(connection.id))
        self.assertNotIn(key, sftp_pool._connections)

    def test_close_sftp_pool_user_closes_all_sessions_for_only_that_user(self) -> None:
        owned_clients = [Mock(), Mock()]
        other_client = Mock()
        with sftp_pool._pool_lock:
            for index, client in enumerate(owned_clients):
                key = sftp_pool._connection_key(f"user:7:session-{index}", "lab", f"vm{index}")
                sftp_pool._connections[key] = sftp_pool.PooledSftpConnection(
                    signature=sftp_pool._vm_signature(make_vm()),
                    client=client,
                )
                sftp_pool._connection_locks[key] = sftp_pool.threading.Lock()
            other_key = sftp_pool._connection_key("user:8:session", "lab", "other")
            sftp_pool._connections[other_key] = sftp_pool.PooledSftpConnection(
                signature=sftp_pool._vm_signature(make_vm()),
                client=other_client,
            )
            sftp_pool._connection_locks[other_key] = sftp_pool.threading.Lock()

        self.assertEqual(sftp_pool.close_sftp_pool_user(7), 2)
        for client in owned_clients:
            client.close.assert_called_once_with()
        other_client.close.assert_not_called()
        self.assertIn(other_key, sftp_pool._connections)

    def test_pooled_connection_reuses_active_client(self) -> None:
        transport = Mock()
        transport.is_active.return_value = True
        client = Mock()
        client.get_transport.return_value = transport
        pooled = sftp_pool.PooledSftpConnection(signature=sftp_pool._vm_signature(make_vm()), client=client)
        with patch("server.sftp_pool.open_ssh_client") as opener:
            self.assertIs(pooled.ensure_open(make_vm()), client)
        opener.assert_not_called()

    def test_pooled_connection_reopens_inactive_client(self) -> None:
        old_transport = Mock()
        old_transport.is_active.return_value = False
        old_client = Mock()
        old_client.get_transport.return_value = old_transport
        new_client = Mock()
        pooled = sftp_pool.PooledSftpConnection(signature=sftp_pool._vm_signature(make_vm()), client=old_client)
        with patch("server.sftp_pool.open_ssh_client", return_value=new_client):
            self.assertIs(pooled.ensure_open(make_vm()), new_client)
        old_client.close.assert_called_once_with()

    def test_paired_command_session_reads_output_and_closes_channel(self) -> None:
        channel = Mock()
        channel.recv_ready.side_effect = [True, False, False]
        channel.recv.return_value = b"output"
        channel.recv_stderr_ready.side_effect = [True, False, False]
        channel.recv_stderr.return_value = b"warning"
        channel.exit_status_ready.return_value = True
        channel.recv_exit_status.return_value = 3
        transport = Mock()
        transport.is_active.return_value = True
        transport.open_session.return_value = channel
        client = Mock()
        client.get_transport.return_value = transport
        settings = Mock(
            channel_open_timeout_seconds=1,
            channel_request_timeout_seconds=2,
            channel_io_timeout_seconds=3,
            remote_command_timeout_seconds=4,
            poll_interval_seconds=0.001,
        )

        with patch("server.sftp_pool.load_ssh_config", return_value=settings):
            result = sftp_pool.SftpCommandSession(client).run("find /srv")

        self.assertEqual((result.exit_code, result.stdout, result.stderr), (3, b"output", b"warning"))
        channel.exec_command.assert_called_once_with("find /srv")
        channel.close.assert_called_once_with()

    def test_ending_sftp_lease_closes_its_paired_ssh_channel(self) -> None:
        client = Mock()
        sftp = Mock()
        command_channel = Mock()

        @sftp_pool.contextmanager
        def base_lease(*_args):
            yield client, sftp

        with patch("server.sftp_pool.lease_sftp_connection", base_lease):
            with sftp_pool.lease_sftp_command_connection("lab", "vm1") as (_, commands):
                commands._channel = command_channel
            self.assertTrue(commands._closed)
        command_channel.close.assert_called_once_with()

    def test_rejected_extra_channel_uses_and_closes_one_dedicated_client(self) -> None:
        client = Mock()
        client.get_transport.return_value.open_session.side_effect = sftp_pool.paramiko.ChannelException(2, "Connect failed")
        dedicated = Mock()
        channel = dedicated.get_transport.return_value.open_session.return_value
        channel.recv_ready.return_value = False
        channel.recv_stderr_ready.return_value = False
        channel.exit_status_ready.return_value = True
        channel.recv_exit_status.return_value = 0
        factory = Mock(return_value=dedicated)
        commands = sftp_pool.SftpCommandSession(client, command_client_factory=factory)
        commands.use_sudo = True
        try:
            commands.run("cp -p -- /a /a.bak")
            commands.run("cp -- /tmp/staged /a")
        finally:
            commands.close()
        factory.assert_called_once_with()
        client.get_transport.return_value.open_session.assert_called_once()
        self.assertEqual(channel.exec_command.call_count, 2)
        self.assertTrue(all(call.args[0].startswith("sudo -S") for call in channel.exec_command.call_args_list))
        dedicated.close.assert_called_once_with()
        client.close.assert_not_called()

    def test_exec_failure_does_not_replay_command_on_another_client(self) -> None:
        client = Mock()
        channel = client.get_transport.return_value.open_session.return_value
        channel.exec_command.side_effect = sftp_pool.paramiko.SSHException("request failed")
        factory = Mock()
        commands = sftp_pool.SftpCommandSession(client, command_client_factory=factory)
        with self.assertRaisesRegex(sftp_pool.paramiko.SSHException, "request failed"):
            commands.run("cp -- /tmp/staged /a")
        factory.assert_not_called()
        channel.exec_command.assert_called_once()
        channel.close.assert_called_once()

    def test_dedicated_client_is_closed_when_its_channel_is_also_rejected(self) -> None:
        client = Mock()
        dedicated = Mock()
        for ssh in (client, dedicated):
            ssh.get_transport.return_value.open_session.side_effect = sftp_pool.paramiko.ChannelException(2, "Connect failed")
        factory = Mock(return_value=dedicated)
        commands = sftp_pool.SftpCommandSession(client, command_client_factory=factory)
        try:
            with self.assertRaises(sftp_pool.paramiko.ChannelException):
                commands.run("cp -- /tmp/staged /a")
        finally:
            commands.close()
        dedicated.close.assert_called_once_with()
        factory.assert_called_once_with()

    def test_sftp_interruption_stops_the_paired_ssh_command(self) -> None:
        command_channel = Mock()
        command_channel.recv_ready.return_value = False
        command_channel.recv_stderr_ready.return_value = False
        command_channel.exit_status_ready.return_value = False
        transport = Mock()
        transport.is_active.return_value = True
        transport.open_session.return_value = command_channel
        client = Mock()
        client.get_transport.return_value = transport
        sftp = Mock()
        sftp.get_channel.return_value.closed = True
        settings = Mock(
            channel_open_timeout_seconds=1,
            channel_request_timeout_seconds=2,
            channel_io_timeout_seconds=3,
            remote_command_timeout_seconds=4,
            poll_interval_seconds=0.001,
        )

        with patch("server.sftp_pool.load_ssh_config", return_value=settings):
            commands = sftp_pool.SftpCommandSession(client, sftp)
            with self.assertRaisesRegex(sftp_pool.paramiko.SSHException, "Paired SFTP channel closed"):
                commands.run("mv old new")
        command_channel.close.assert_called_once_with()

    def test_close_target_removes_and_closes_one_pooled_connection(self) -> None:
        key = sftp_pool._connection_key("7", "lab", "vm1")
        client = Mock()
        connection = sftp_pool.PooledSftpConnection(
            signature=sftp_pool._vm_signature(make_vm()),
            client=client,
        )
        with sftp_pool._pool_lock:
            sftp_pool._connections[key] = connection
            sftp_pool._connection_locks[key] = sftp_pool.threading.Lock()

        self.assertTrue(sftp_pool.close_sftp_pool_target("7", "lab", "vm1"))
        client.close.assert_called_once_with()
        self.assertFalse(sftp_pool.close_sftp_pool_target("7", "lab", "vm1"))

    def test_close_target_isolated_by_pool_owner(self) -> None:
        first_key = sftp_pool._connection_key("7", "lab", "vm1")
        second_key = sftp_pool._connection_key("8", "lab", "vm1")
        first = sftp_pool.PooledSftpConnection(signature=sftp_pool._vm_signature(make_vm()), client=Mock())
        second = sftp_pool.PooledSftpConnection(signature=sftp_pool._vm_signature(make_vm()), client=Mock())
        with sftp_pool._pool_lock:
            sftp_pool._connections.update({first_key: first, second_key: second})
            sftp_pool._connection_locks.update({
                first_key: sftp_pool.threading.Lock(),
                second_key: sftp_pool.threading.Lock(),
            })

        self.assertTrue(sftp_pool.close_sftp_pool_target("7", "lab", "vm1"))
        self.assertNotIn(first_key, sftp_pool._connections)
        self.assertIn(second_key, sftp_pool._connections)

    def test_close_vm_removes_target_for_all_pool_owners(self) -> None:
        first_key = sftp_pool._connection_key("7", "lab", "vm1")
        second_key = sftp_pool._connection_key("8", "lab", "vm1")
        other_key = sftp_pool._connection_key("7", "lab", "vm2")
        connections = {
            first_key: sftp_pool.PooledSftpConnection(signature=sftp_pool._vm_signature(make_vm()), client=Mock()),
            second_key: sftp_pool.PooledSftpConnection(signature=sftp_pool._vm_signature(make_vm()), client=Mock()),
            other_key: sftp_pool.PooledSftpConnection(signature=sftp_pool._vm_signature(make_vm()), client=Mock()),
        }
        with sftp_pool._pool_lock:
            sftp_pool._connections.update(connections)
            sftp_pool._connection_locks.update({
                key: sftp_pool.threading.Lock()
                for key in connections
            })

        self.assertEqual(sftp_pool.close_sftp_pool_vm("lab", "vm1"), 2)
        self.assertNotIn(first_key, sftp_pool._connections)
        self.assertNotIn(second_key, sftp_pool._connections)
        self.assertIn(other_key, sftp_pool._connections)

    def test_waiting_lease_does_not_reopen_closed_orphan(self) -> None:
        signature = sftp_pool._vm_signature(make_vm())
        key = sftp_pool._connection_key("7", "lab", "vm1")
        old_client = Mock()
        old = sftp_pool.PooledSftpConnection(signature=signature, client=old_client)
        lock = sftp_pool.threading.Lock()
        lock.acquire()
        with sftp_pool._pool_lock:
            sftp_pool._connections[key] = old
            sftp_pool._connection_locks[key] = lock

        self.assertTrue(sftp_pool.close_sftp_pool_target("7", "lab", "vm1"))
        lock.release()
        next_lock, replacement = sftp_pool._acquire_connection(key, signature)
        try:
            self.assertIsNot(replacement, old)
            self.assertIs(sftp_pool._connections[key], replacement)
            old_client.close.assert_called_once_with()
        finally:
            sftp_pool._release_connection(key, next_lock, replacement)

    def test_connection_lock_can_be_released_by_streaming_thread(self) -> None:
        signature = sftp_pool._vm_signature(make_vm())
        key = sftp_pool._connection_key("7", "lab", "vm1")
        connection_lock, connection = sftp_pool._acquire_connection(key, signature)
        errors = []

        def release() -> None:
            try:
                sftp_pool._release_connection(key, connection_lock, connection)
            except Exception as error:
                errors.append(error)

        thread = sftp_pool.threading.Thread(target=release)
        thread.start()
        thread.join(timeout=1)

        self.assertFalse(thread.is_alive())
        self.assertEqual(errors, [])
        self.assertTrue(connection_lock.acquire(blocking=False))
        connection_lock.release()

    def test_idle_reaper_closes_only_expired_connections(self) -> None:
        expired_key = sftp_pool._connection_key("7", "lab", "vm1")
        recent_key = sftp_pool._connection_key("7", "lab", "vm2")
        expired = sftp_pool.PooledSftpConnection(
            signature=sftp_pool._vm_signature(make_vm()),
            client=Mock(),
            last_used=10,
        )
        recent = sftp_pool.PooledSftpConnection(
            signature=sftp_pool._vm_signature(make_vm()),
            client=Mock(),
            last_used=80,
        )
        with sftp_pool._pool_lock:
            sftp_pool._connections.update({expired_key: expired, recent_key: recent})
            sftp_pool._connection_locks.update({
                expired_key: sftp_pool.threading.Lock(),
                recent_key: sftp_pool.threading.Lock(),
            })

        with (
            patch("server.sftp_pool.monotonic", return_value=100),
            patch("server.sftp_pool.load_ssh_config", return_value=Mock(ssh_page_idle_timeout_seconds=60)),
        ):
            self.assertEqual(sftp_pool.close_idle_sftp_pool_connections(), 1)

        self.assertNotIn(expired_key, sftp_pool._connections)
        self.assertIn(recent_key, sftp_pool._connections)

    def test_idle_reaper_does_not_interrupt_an_active_transfer(self) -> None:
        key = sftp_pool._connection_key("user:7:session", "lab", "vm1")
        lock, connection = sftp_pool._acquire_connection(key, sftp_pool._vm_signature(make_vm()))
        connection.client = Mock()
        connection.last_used = 1
        with patch("server.sftp_pool.monotonic", return_value=100), patch(
            "server.sftp_pool.load_ssh_config", return_value=Mock(ssh_page_idle_timeout_seconds=60)
        ):
            self.assertEqual(sftp_pool.close_idle_sftp_pool_connections(), 0)
            self.assertFalse(connection.close_requested)
            sftp_pool._release_connection(key, lock, connection)
            self.assertEqual(sftp_pool.close_idle_sftp_pool_connections(), 0)
            connection.client.close.assert_not_called()

    def test_debug_pool_exposes_owner_and_real_connection_timestamps(self) -> None:
        vm = make_vm()
        client = Mock()
        client.get_transport.return_value.is_active.return_value = True
        key = sftp_pool._connection_key("user:7:private-session-hash", "lab", "vm1")
        lock, connection = sftp_pool._acquire_connection(key, sftp_pool._vm_signature(vm))
        with patch("server.sftp_pool.open_ssh_client", return_value=client) as opened:
            connection.ensure_open(vm)
            started = connection.started_at
            connection.ensure_open(vm)
            opened.assert_called_once()
            self.assertEqual(connection.started_at, started)
        sftp_pool._release_connection(key, lock, connection)
        row = sftp_pool.list_sftp_pool_connections()[0]
        self.assertEqual(row["owner_user_id"], 7)
        self.assertIsNotNone(row["started_at"])
        self.assertIsNotNone(row["updated_at"])
        self.assertNotIn("private-session-hash", str(row))


class ConnectionOwnerApiTests(unittest.IsolatedAsyncioTestCase):
    async def test_debug_enriches_visible_owners_without_exposing_user_profiles(self) -> None:
        from server.api.routers import connections
        viewer = Mock(id=7, username="alice", ad_domain="LAB", display_name="Alice")
        viewer.can_remote_access.side_effect = lambda site: site == "lab"
        with patch.object(connections, "require_dev_user", return_value=viewer), patch.object(
            connections, "list_connections", return_value=[
                {"id": "ssh", "site": "lab", "owner_user_id": 7},
                {"id": "hidden", "site": "secret", "owner_user_id": 99},
            ]
        ), patch.object(connections, "list_sftp_pool_connections", return_value=[
            {"id": "sftp", "site": "lab", "owner_user_id": 8}
        ]), patch.object(connections.oss_pool, "list_clients", return_value=[
            {"id": "oss", "site": "oss-lab", "owner_user_id": 8},
            {"id": "hidden-oss", "site": "secret", "owner_user_id": 99},
        ]), patch.object(connections.audit, "get_user", new_callable=AsyncMock) as lookup:
            viewer.can_oss_access.side_effect = lambda site: site == "oss-lab"
            lookup.return_value = {"name": "bob", "dc": "LAB", "display_name": "Bob", "mail": "private"}
            result = await connections.debug_connections(Mock())
        self.assertEqual(len(result["ssh"]), 1)
        self.assertEqual(result["ssh"][0]["owner_username"], "LAB/alice")
        self.assertEqual(result["sftp"][0]["owner_display_name"], "Bob")
        self.assertEqual(len(result["oss"]), 1)
        self.assertEqual(result["oss"][0]["owner_display_name"], "Bob")
        self.assertNotIn("private", str(result))
        lookup.assert_awaited_once_with(8)

    async def test_debug_oss_close_is_developer_only_and_checks_oss_permission(self) -> None:
        from fastapi import HTTPException
        from server.api.routers import connections
        viewer = Mock()
        item = {"id": "oss", "site": "lab", "instance": "one"}
        with patch.object(connections, "require_dev_user", return_value=viewer) as require_dev, patch.object(
            connections.oss_pool, "list_clients", return_value=[item]
        ), patch.object(connections.oss_pool, "close_client", return_value=True) as close:
            viewer.can_oss_access.return_value = False
            with self.assertRaises(HTTPException) as denied:
                connections.debug_close_oss_connection("oss", Mock())
            self.assertEqual(denied.exception.status_code, 403)
            close.assert_not_called()
            viewer.can_oss_access.return_value = True
            self.assertEqual(connections.debug_close_oss_connection("oss", Mock()), {"closed": True})
            close.assert_called_once_with("oss")
            with self.assertRaises(HTTPException) as missing:
                connections.debug_close_oss_connection("missing", Mock())
            self.assertEqual(missing.exception.status_code, 404)
            require_dev.assert_called()

    async def test_debug_close_all_closes_only_visible_oss_clients(self) -> None:
        from server.api.routers import connections
        viewer = Mock()
        viewer.can_oss_access.side_effect = lambda site: site == "lab"
        with patch.object(connections, "require_dev_user", return_value=viewer), patch.object(
            connections, "list_connections", return_value=[]
        ), patch.object(connections, "list_sftp_pool_connections", return_value=[]), patch.object(
            connections.oss_pool, "list_clients", return_value=[
                {"id": "visible", "site": "lab"}, {"id": "hidden", "site": "secret"},
            ]
        ), patch.object(connections.oss_pool, "close_client", return_value=True) as close:
            result = connections.debug_close_all_connections(Mock())
        self.assertEqual(result["closed_oss"], 1)
        close.assert_called_once_with("visible")


if __name__ == "__main__":
    unittest.main()

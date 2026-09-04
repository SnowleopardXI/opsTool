from __future__ import annotations

import unittest
from unittest.mock import AsyncMock, patch

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.testclient import TestClient

from server import audit
from server.api import audit_context, dependencies
from server.api.middleware import AuthenticationAuditMiddleware
from server.api.routers import auth, users
from server.models import ActionConfig, HealthCheckConfig, ServiceConfig, SiteConfig, UserCreateRequest, VMConfig
from tests.factories import make_user


def make_request(path: str = "/api/configs/lab", user: audit.AuditUser | None = None) -> Request:
    request = Request({"type": "http", "method": "GET", "path": path, "headers": [], "query_string": b""})
    if user is not None:
        request.state.audit_user = user
    return request


class ApiDependencyTests(unittest.TestCase):
    def test_resource_types_are_classified(self) -> None:
        cases = {
            "/api/auth/me": "authentication",
            "/api/users": "user",
            "/api/sftp/list": "remote_file",
            "/api/configs/lab": "config",
            "/api/scripts": "script",
            "/api/debug/connections": "connection",
            "/api/audit/logs": "audit",
            "/api/health": "request",
        }
        for path, expected in cases.items():
            with self.subTest(path=path):
                self.assertEqual(audit_context.resource_type_for_path(path), expected)

    def test_missing_user_and_permission_checks_return_expected_statuses(self) -> None:
        with self.assertRaises(HTTPException) as missing:
            dependencies.request_user(make_request())
        self.assertEqual(missing.exception.status_code, 401)

        standard = make_user(is_dev=False, is_local_admin=False, all_sites=False, sites=frozenset())
        with self.assertRaises(HTTPException) as forbidden:
            dependencies.require_dev_user(make_request(user=standard))
        self.assertEqual(forbidden.exception.status_code, 403)

        limited = make_user(
            is_local_admin=False,
            all_sites=False,
            sites=frozenset({"lab"}),
            remote_access_all_sites=False,
            remote_access_sites=frozenset(),
        )
        with self.assertRaises(HTTPException) as remote_forbidden:
            dependencies.require_remote_access(make_request(user=limited), "lab")
        self.assertEqual(remote_forbidden.exception.status_code, 403)

        non_local_admin = make_user(is_local_admin=True, ad_domain="corp")
        with self.assertRaises(HTTPException) as admin_forbidden:
            dependencies.require_local_admin(make_request(user=non_local_admin))
        self.assertEqual(admin_forbidden.exception.status_code, 403)

    def test_public_config_redacts_secrets_scripts_and_remote_paths(self) -> None:
        config = SiteConfig(
            site="lab",
            tag="Production",
            vms={
                "vm1": VMConfig(
                    ip="10.0.0.1",
                    user="root",
                    password="secret",
                    key="private",
                    health_check=HealthCheckConfig(script="secret check", variables={"port": "443"}),
                    services={
                        "api": ServiceConfig(
                            location="/srv/private",
                            use_sudo=True,
                            actions={"restart": ActionConfig(script="secret command", variables={"env": "prod"})},
                        )
                    },
                )
            },
        )
        public = dependencies.public_config(config)
        self.assertEqual(public.tag, "Production")
        vm = public.vms["vm1"]
        self.assertEqual((vm.ip, vm.user, vm.password, vm.key), ("", "", None, None))
        self.assertEqual(vm.services["api"].location, "")
        self.assertFalse(vm.services["api"].use_sudo)
        self.assertEqual(vm.services["api"].actions["restart"].variables, {"env": "prod"})  # type: ignore[union-attr]

    def test_developer_sees_original_config(self) -> None:
        config = SiteConfig(site="lab")
        self.assertIs(dependencies.visible_config(config, make_user(is_dev=True)), config)

    def test_group_sites_use_configured_casing_and_reject_unknown_sites(self) -> None:
        with patch("server.api.routers.users.config_store.load_all_configs", return_value={"Lab": SiteConfig(site="Lab")}):
            self.assertEqual(users._canonical_group_sites(False, [" lab ", "LAB"]), ["Lab"])
            with self.assertRaises(HTTPException) as unknown:
                users._canonical_group_sites(False, ["missing"])
        self.assertEqual(unknown.exception.status_code, 400)

    def test_auth_response_sorts_site_lists_and_cookie_is_hardened(self) -> None:
        user = make_user(sites=frozenset({"z", "a"}), remote_access_sites=frozenset({"b", "a"}))
        self.assertEqual(auth._auth_user_response(user).sites, ["a", "z"])
        response = Response()
        with patch("server.api.routers.auth.audit.session_cookie_name", return_value="session"), patch(
            "server.api.routers.auth.audit.session_ttl_seconds", return_value=3600
        ), patch("server.api.routers.auth.audit.session_cookie_secure", return_value=True):
            auth._set_session_cookie(response, "token")
        cookie = response.headers["set-cookie"]
        self.assertIn("HttpOnly", cookie)
        self.assertIn("SameSite=strict", cookie)
        self.assertIn("Secure", cookie)


class AuthenticationMiddlewareTests(unittest.TestCase):
    def test_unauthenticated_api_request_is_rejected_and_audited(self) -> None:
        app = FastAPI()

        @app.get("/api/private")
        def private() -> dict[str, bool]:
            return {"ok": True}

        app.add_middleware(AuthenticationAuditMiddleware)
        record = AsyncMock()
        with patch("server.api.middleware.audit.get_session_user", AsyncMock(return_value=None)), patch(
            "server.api.middleware.audit.record_operation", record
        ):
            response = TestClient(app).get("/api/private")
        self.assertEqual(response.status_code, 401)
        self.assertEqual(response.json(), {"detail": "Authentication required."})
        self.assertEqual(record.await_args.kwargs["status_code"], 401)


class UserCrudErrorTests(unittest.IsolatedAsyncioTestCase):
    async def test_create_user_reports_invalid_groups_as_bad_request(self) -> None:
        request = make_request("/api/users", make_user())
        payload = UserCreateRequest(dc="corp", name="alice", group_ids=[999])
        with patch.object(users.audit, "get_ad_user_profile", new=AsyncMock(return_value={
            "dc": "corp",
            "sAMAccountName": "alice",
        })), patch.object(
            users.audit,
            "create_ad_user",
            new=AsyncMock(side_effect=ValueError("One or more selected groups do not exist.")),
        ):
            with self.assertRaises(HTTPException) as error:
                await users.create_managed_user(payload, request)

        self.assertEqual(error.exception.status_code, 400)


if __name__ == "__main__":
    unittest.main()

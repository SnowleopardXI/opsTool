from __future__ import annotations

import unittest
from types import SimpleNamespace

from server import main


class MainApplicationTests(unittest.TestCase):
    def test_health_endpoint_payload(self) -> None:
        self.assertEqual(main.health(), {"status": "ok"})

    def test_openapi_protects_api_operations_but_leaves_login_public(self) -> None:
        previous = main.app.openapi_schema
        try:
            main.app.openapi_schema = None
            schema = main._openapi_with_session_cookie()
        finally:
            main.app.openapi_schema = previous
        self.assertNotIn("security", schema["paths"]["/login"]["post"])
        self.assertEqual(
            schema["paths"]["/api/health"]["get"]["security"],
            [{main.OPENAPI_SESSION_COOKIE_SCHEME: []}],
        )
        self.assertIn(main.OPENAPI_SESSION_COOKIE_SCHEME, schema["components"]["securitySchemes"])

    def test_websocket_origin_accepts_same_host_and_rejects_missing_origin(self) -> None:
        allowed = SimpleNamespace(
            headers={"origin": "https://ops.example", "host": "ops.example", "x-forwarded-proto": "https"},
            url=SimpleNamespace(scheme="wss"),
        )
        missing = SimpleNamespace(headers={"host": "ops.example"}, url=SimpleNamespace(scheme="wss"))
        self.assertTrue(main._websocket_origin_allowed(allowed))
        self.assertFalse(main._websocket_origin_allowed(missing))


if __name__ == "__main__":
    unittest.main()

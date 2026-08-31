from __future__ import annotations

import json
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import Mock, patch

from server import audit, operation_logging
from tests.factories import make_user


class OperationLoggingTests(unittest.TestCase):
    def test_compact_mapping_keeps_false_and_zero_but_drops_empty_values(self) -> None:
        self.assertEqual(
            operation_logging._compact_mapping({"none": None, "empty": "", "false": False, "zero": 0}),
            {"false": False, "zero": 0},
        )

    def test_operation_event_uses_operation_start_time_and_structured_fields(self) -> None:
        logger = Mock()
        started = datetime(2026, 8, 31, 12, 0, tzinfo=timezone(timedelta(hours=8)))
        target = audit.AuditTarget(resource_type="action", site="lab", vm="vm1", exit_code=0)
        with patch("server.operation_logging.configure_logging"), patch(
            "server.operation_logging.logging.getLogger", return_value=logger
        ):
            operation_logging.log_operation(
                started_at=started,
                user=make_user(),
                method="POST",
                path="/api/run",
                route="/api/run",
                status_code=200,
                success=True,
                client_ip="127.0.0.1",
                duration_ms=10,
                target=target,
                error_message=None,
                ad_domain=None,
                username=None,
            )
        event = json.loads(logger.info.call_args.args[0])
        self.assertEqual(event["timestamp"], "2026-08-31T04:00:00+00:00")
        self.assertEqual(event["target"]["site"], "lab")
        self.assertEqual(event["result"]["exit_code"], 0)

    def test_websocket_event_does_not_duplicate_http_request_fields(self) -> None:
        logger = Mock()
        with patch("server.operation_logging.configure_logging"), patch(
            "server.operation_logging.logging.getLogger", return_value=logger
        ):
            operation_logging.log_operation(
                started_at=datetime.now(timezone.utc),
                user=None,
                method="WEBSOCKET",
                path="/ws",
                route="/ws",
                status_code=4401,
                success=False,
                client_ip="127.0.0.1",
                duration_ms=1,
                target=audit.AuditTarget(resource_type="shell"),
                error_message="Authentication required",
                ad_domain=None,
                username=None,
            )
        self.assertEqual(json.loads(logger.info.call_args.args[0])["request"], {"client_ip": "127.0.0.1"})


if __name__ == "__main__":
    unittest.main()

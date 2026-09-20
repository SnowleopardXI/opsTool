from __future__ import annotations

import os
import unittest
from unittest.mock import patch

from server import audit
from tests.factories import make_user


class AsyncContext:
    def __init__(self, value, events: list[str], label: str) -> None:
        self.value = value
        self.events = events
        self.label = label

    async def __aenter__(self):
        self.events.append(f"{self.label}:enter")
        return self.value

    async def __aexit__(self, exc_type, exc, traceback) -> bool:
        self.events.append(f"{self.label}:exit")
        return False


class FakeConnection:
    def __init__(self) -> None:
        self.events: list[str] = []
        self.calls: list[tuple[str, tuple[object, ...]]] = []

    def transaction(self) -> AsyncContext:
        return AsyncContext(self, self.events, "transaction")

    async def execute(self, query: str, *args: object) -> None:
        self.calls.append((" ".join(query.split()), args))

    async def executemany(self, query: str, args: list[tuple[object, ...]]) -> None:
        self.calls.append((" ".join(query.split()), tuple(args)))


class FakePool:
    def __init__(self) -> None:
        self.connection = FakeConnection()
        self.events: list[str] = []
        self.direct_calls: list[tuple[str, tuple[object, ...]]] = []

    def acquire(self) -> AsyncContext:
        return AsyncContext(self.connection, self.events, "acquire")

    async def execute(self, query: str, *args: object) -> None:
        self.direct_calls.append((" ".join(query.split()), args))


class AuditTests(unittest.TestCase):
    def test_site_and_remote_access_are_case_insensitive(self) -> None:
        user = make_user(
            is_dev=False,
            is_local_admin=False,
            all_sites=False,
            sites=frozenset({"lab"}),
            remote_access_all_sites=False,
            remote_access_sites=frozenset({"prod"}),
        )
        self.assertTrue(user.can_access_site("LAB"))
        self.assertFalse(user.can_access_site("prod"))
        self.assertTrue(user.can_remote_access("PROD"))

    def test_boolean_environment_parser_accepts_known_values(self) -> None:
        with patch.dict(os.environ, {"FLAG": "yes"}):
            self.assertTrue(audit._env_bool("FLAG", False))
        with patch.dict(os.environ, {"FLAG": "off"}):
            self.assertFalse(audit._env_bool("FLAG", True))
        with patch.dict(os.environ, {"FLAG": "sometimes"}):
            with self.assertRaisesRegex(RuntimeError, "boolean"):
                audit._env_bool("FLAG", False)

    def test_numeric_environment_values_enforce_minimums(self) -> None:
        with patch.dict(os.environ, {"COUNT": "2", "SECONDS": "0.5"}):
            self.assertEqual(audit._env_int("COUNT", 1, 1), 2)
            self.assertEqual(audit._env_float("SECONDS", 1, 0.1), 0.5)
        with patch.dict(os.environ, {"COUNT": "0"}):
            with self.assertRaisesRegex(RuntimeError, "at least 1"):
                audit._env_int("COUNT", 1, 1)

    def test_password_hash_round_trip_and_malformed_hash(self) -> None:
        password_hash = audit._hash_password("correct horse battery staple")
        self.assertTrue(audit._verify_password("correct horse battery staple", password_hash))
        self.assertFalse(audit._verify_password("wrong", password_hash))
        self.assertFalse(audit._verify_password("secret", "not-a-valid-hash"))

    def test_bootstrap_password_rejects_defaults_and_short_values(self) -> None:
        for password in ("short", "change-me", "replace-with-a-strong-password"):
            with self.subTest(password=password), self.assertRaises(RuntimeError):
                audit._validate_bootstrap_password(password)

    def test_group_sites_are_trimmed_deduplicated_and_sorted(self) -> None:
        self.assertEqual(audit._normalize_group_sites([" Prod ", "lab", "PROD"], False), ["lab", "Prod"])
        self.assertEqual(audit._normalize_group_sites(["lab"], True), [])
        with self.assertRaises(ValueError):
            audit._normalize_group_sites([" "], False)

    def test_session_token_hash_is_deterministic_and_not_plaintext(self) -> None:
        first = audit._token_hash("token")
        self.assertEqual(first, audit._token_hash("token"))
        self.assertNotEqual(first, "token")


class AuditResourceReferenceTests(unittest.IsolatedAsyncioTestCase):
    async def test_whole_config_cleanup_uses_one_transaction_and_casefolded_site(self) -> None:
        pool = FakePool()
        with patch.object(audit, "_pool", pool):
            await audit.delete_config_resource_references(
                "Lab",
                ["vm-old"],
                [("vm1", "service-old")],
                [("vm1", "api", "action-old")],
            )

        self.assertEqual(pool.events, ["acquire:enter", "acquire:exit"])
        self.assertEqual(pool.connection.events, ["transaction:enter", "transaction:exit"])
        self.assertEqual(len(pool.connection.calls), 3)
        self.assertEqual(pool.connection.calls[0][1], ("lab", ["vm-old"]))
        self.assertEqual(pool.connection.calls[1][1], (("lab", "vm1", "service-old"),))
        self.assertEqual(pool.connection.calls[2][1], (("lab", "vm1", "api", "action-old"),))

    async def test_empty_whole_config_cleanup_does_not_require_database(self) -> None:
        with patch.object(audit, "_require_pool", side_effect=AssertionError("database should not be used")):
            await audit.delete_config_resource_references("lab", [], [], [])

    async def test_action_rename_removes_collision_before_update_in_one_transaction(self) -> None:
        pool = FakePool()
        with patch.object(audit, "_pool", pool):
            await audit.rename_action_references("Lab", "vm1", "api", "start", "restart")

        self.assertEqual(pool.connection.events, ["transaction:enter", "transaction:exit"])
        self.assertEqual(len(pool.connection.calls), 2)
        delete_query, delete_args = pool.connection.calls[0]
        update_query, update_args = pool.connection.calls[1]
        self.assertTrue(delete_query.startswith("DELETE FROM maintain_tool_user_action_variable_values"))
        self.assertEqual(delete_args, ("lab", "vm1", "api", "restart"))
        self.assertTrue(update_query.startswith("UPDATE maintain_tool_user_action_variable_values"))
        self.assertEqual(update_args, ("lab", "vm1", "api", "start", "restart"))


if __name__ == "__main__":
    unittest.main()

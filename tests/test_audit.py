from __future__ import annotations

import os
import unittest
from unittest.mock import patch

from server import audit
from tests.factories import make_user


class AuditTests(unittest.TestCase):
    def test_site_and_remote_access_are_case_insensitive(self) -> None:
        user = make_user(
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


if __name__ == "__main__":
    unittest.main()

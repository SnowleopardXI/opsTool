from __future__ import annotations

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from server.version import UNKNOWN, get_version_info


class VersionInfoTests(unittest.TestCase):
    def setUp(self) -> None:
        self.environment = patch.dict(
            os.environ,
            {
                "MAINTAIN_TOOL_VERSION": "",
                "MAINTAIN_TOOL_FRONTEND_HASH": "",
                "MAINTAIN_TOOL_BACKEND_HASH": "",
                "MAINTAIN_TOOL_BUILD_TIME": "",
            },
            clear=False,
        )
        self.environment.start()
        self.addCleanup(self.environment.stop)

    def test_version_file_values_are_returned(self) -> None:
        payload = {
            "version": "20260831_120000-abc1234",
            "frontend_hash": "frontend123",
            "backend_hash": "backend456",
            "build_time": "2026-08-31T12:00:00+0800",
        }

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "version.json").write_text(json.dumps(payload), encoding="utf-8")
            with patch("server.version._git_hash", return_value="git7890"):
                self.assertEqual(get_version_info(root), payload)

    def test_environment_overrides_hashes_and_fills_missing_metadata(self) -> None:
        with tempfile.TemporaryDirectory() as directory, patch.dict(
            os.environ,
            {
                "MAINTAIN_TOOL_VERSION": "release-from-env",
                "MAINTAIN_TOOL_FRONTEND_HASH": "frontend-from-env",
                "MAINTAIN_TOOL_BACKEND_HASH": "backend-from-env",
                "MAINTAIN_TOOL_BUILD_TIME": "time-from-env",
            },
        ), patch("server.version._git_hash", return_value="git7890"):
            self.assertEqual(
                get_version_info(Path(directory)),
                {
                    "version": "release-from-env",
                    "frontend_hash": "frontend-from-env",
                    "backend_hash": "backend-from-env",
                    "build_time": "time-from-env",
                },
            )

    def test_invalid_version_file_falls_back_to_git_hash(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "version.json").write_text("not valid json", encoding="utf-8")
            with patch("server.version._git_hash", return_value="git7890"):
                self.assertEqual(
                    get_version_info(root),
                    {
                        "version": "git7890",
                        "frontend_hash": "git7890",
                        "backend_hash": "git7890",
                        "build_time": UNKNOWN,
                    },
                )

    def test_missing_version_sources_return_unknown(self) -> None:
        with tempfile.TemporaryDirectory() as directory, patch(
            "server.version._git_hash", return_value=None
        ):
            self.assertEqual(
                get_version_info(Path(directory)),
                {
                    "version": UNKNOWN,
                    "frontend_hash": UNKNOWN,
                    "backend_hash": UNKNOWN,
                    "build_time": UNKNOWN,
                },
            )


if __name__ == "__main__":
    unittest.main()

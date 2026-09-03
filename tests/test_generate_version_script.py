from __future__ import annotations

import json
import re
import subprocess
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "generate-version.sh"


class GenerateVersionScriptTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary_directory.cleanup)
        self.repository = Path(self.temporary_directory.name) / "repository"
        self.repository.mkdir()
        subprocess.run(["git", "init", "-q", str(self.repository)], check=True)
        subprocess.run(["git", "-C", str(self.repository), "config", "user.name", "CI Test"], check=True)
        subprocess.run(["git", "-C", str(self.repository), "config", "user.email", "ci@example.invalid"], check=True)
        (self.repository / "README.md").write_text("test\n", encoding="utf-8")
        subprocess.run(["git", "-C", str(self.repository), "add", "README.md"], check=True)
        subprocess.run(["git", "-C", str(self.repository), "commit", "-q", "-m", "test"], check=True)
        self.commit_sha = subprocess.run(
            ["git", "-C", str(self.repository), "rev-parse", "--short", "HEAD"],
            check=True,
            capture_output=True,
            text=True,
        ).stdout.strip()

    def test_generates_expected_json_file_and_creates_parent_directory(self) -> None:
        output = Path(self.temporary_directory.name) / "nested" / "version.json"
        result = subprocess.run(
            ["sh", str(SCRIPT), str(output), str(self.repository)],
            check=True,
            capture_output=True,
            text=True,
        )

        payload = json.loads(output.read_text(encoding="utf-8"))
        self.assertRegex(payload["version"], rf"^\d{{8}}_\d{{6}}-{re.escape(self.commit_sha)}$")
        self.assertEqual(payload["frontend_hash"], self.commit_sha)
        self.assertEqual(payload["backend_hash"], self.commit_sha)
        self.assertRegex(payload["build_time"], r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{4}$")
        self.assertIn(payload["version"], result.stdout)

    def test_dash_output_writes_only_json_to_stdout(self) -> None:
        result = subprocess.run(
            ["sh", str(SCRIPT), "-", str(self.repository)],
            check=True,
            capture_output=True,
            text=True,
        )
        payload = json.loads(result.stdout)
        self.assertEqual(payload["frontend_hash"], self.commit_sha)

    def test_rejects_extra_arguments(self) -> None:
        result = subprocess.run(
            ["sh", str(SCRIPT), "version.json", str(self.repository), "extra"],
            capture_output=True,
            text=True,
        )
        self.assertEqual(result.returncode, 2)
        self.assertIn("Usage:", result.stderr)


if __name__ == "__main__":
    unittest.main()

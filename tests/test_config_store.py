from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from server import config_store
from server.models import AdApiConfig, ScriptsConfig, SharedScript, SiteConfig
from tests.factories import make_site, make_vm


class ConfigStoreTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary_directory.cleanup)
        self.config_patch = patch.object(config_store, "CONFIG_DIR", Path(self.temporary_directory.name))
        self.config_patch.start()
        self.addCleanup(self.config_patch.stop)

    def test_site_config_round_trip_and_summary(self) -> None:
        config_store.save_config(make_site())
        loaded = config_store.load_config("lab")
        self.assertEqual(loaded.vms["vm1"].services["api"].location, "/srv/api")
        self.assertEqual(
            config_store.list_configs()[0].model_dump(),
            {"site": "lab", "tag": "", "vm_count": 1, "service_count": 1, "action_count": 1},
        )

    def test_create_config_does_not_overwrite_existing_site(self) -> None:
        original = config_store.create_config(make_site("lab"))

        with self.assertRaisesRegex(config_store.ConfigStoreError, "already exists"):
            config_store.create_config(SiteConfig(site="lab", tag="replacement"))

        self.assertEqual(config_store.load_config("lab"), original)

    def test_atomic_save_failure_preserves_existing_config(self) -> None:
        original = config_store.save_config(make_site("lab"))

        with patch.object(config_store.json, "dump", side_effect=OSError("disk failure")):
            with self.assertRaisesRegex(OSError, "disk failure"):
                config_store.save_config(SiteConfig(site="lab", tag="replacement"))

        self.assertEqual(config_store.load_config("lab"), original)
        self.assertEqual(list((Path(self.temporary_directory.name) / "sites").glob("*.tmp")), [])

    def test_site_tag_is_normalized_persisted_and_summarized(self) -> None:
        config = SiteConfig.model_validate({**make_site().model_dump(), "tag": "  Production  "})
        config_store.save_config(config)

        self.assertEqual(config_store.load_config("lab").tag, "Production")
        self.assertEqual(config_store.list_configs()[0].tag, "Production")

    def test_site_names_reject_path_traversal(self) -> None:
        with self.assertRaises(config_store.ConfigStoreError):
            config_store.load_config("../secret")

    def test_vm_names_reject_unaddressable_path_segments(self) -> None:
        with self.assertRaisesRegex(ValueError, "URL path"):
            SiteConfig(site="lab", vms={"group/vm": make_vm()})

    def test_scripts_round_trip_and_duplicate_ids_are_rejected(self) -> None:
        scripts = ScriptsConfig(scripts=[SharedScript(id="restart", name="Restart", body="true")])
        config_store.save_scripts(scripts)
        self.assertEqual(config_store.load_scripts(), scripts)
        with self.assertRaisesRegex(config_store.ConfigStoreError, "duplicate"):
            config_store.save_scripts(
                ScriptsConfig(
                    scripts=[
                        SharedScript(id="same", name="One"),
                        SharedScript(id="same", name="Two"),
                    ]
                )
            )

    def test_missing_optional_configs_use_safe_defaults(self) -> None:
        self.assertEqual(config_store.load_scripts(), ScriptsConfig())
        self.assertEqual(config_store.load_ad_config(), AdApiConfig())
        self.assertFalse(config_store.load_ssh_config().allow_private_key_export)

    def test_delete_config_removes_only_the_requested_site(self) -> None:
        config_store.save_config(make_site("lab"))
        config_store.save_config(make_site("prod"))
        config_store.delete_config("lab")
        self.assertEqual(list(config_store.load_all_configs()), ["prod"])
        with self.assertRaises(FileNotFoundError):
            config_store.delete_config("missing")

    def test_rename_config_updates_file_and_site_value(self) -> None:
        config_store.save_config(make_site("lab"))

        renamed = config_store.rename_config("lab", "production")

        self.assertEqual(renamed.site, "production")
        self.assertEqual(config_store.load_config("production").site, "production")
        with self.assertRaises(FileNotFoundError):
            config_store.load_config("lab")

    def test_rename_config_does_not_overwrite_existing_site(self) -> None:
        config_store.save_config(make_site("lab"))
        config_store.save_config(make_site("production"))

        with self.assertRaisesRegex(config_store.ConfigStoreError, "already exists"):
            config_store.rename_config("lab", "production")

    def test_rename_config_rejects_case_only_change(self) -> None:
        config_store.save_config(make_site("lab"))

        with self.assertRaisesRegex(config_store.ConfigStoreError, "capitalization"):
            config_store.rename_config("lab", "LAB")

    def test_rename_config_write_failure_preserves_source(self) -> None:
        original = config_store.save_config(make_site("lab"))

        with patch.object(config_store.os, "link", side_effect=OSError("disk failure")):
            with self.assertRaisesRegex(OSError, "disk failure"):
                config_store.rename_config("lab", "production")

        self.assertEqual(config_store.load_config("lab"), original)
        with self.assertRaises(FileNotFoundError):
            config_store.load_config("production")


if __name__ == "__main__":
    unittest.main()

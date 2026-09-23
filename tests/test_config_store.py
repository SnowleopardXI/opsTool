from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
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

    def test_keys_are_centralized_deduplicated_and_resolved(self) -> None:
        config = make_site()
        config.vms["vm1"].key = "private test key"
        config.vms["vm1"].putty_key = "putty test key"
        config = config_store.save_config(config)
        config_store.save_config(config.model_copy(update={"site": "other"}))
        root = Path(self.temporary_directory.name)
        first = json.loads((root / "sites/lab.json").read_text())["vms"]["vm1"]
        second = json.loads((root / "sites/other.json").read_text())["vms"]["vm1"]
        self.assertNotIn("key", first)
        self.assertNotIn("putty_key", first)
        self.assertEqual(first["key_ref"], second["key_ref"])
        self.assertEqual(len(json.loads((root / "keys.json").read_text())["keys"]), 2)
        self.assertEqual((root / "keys.json").stat().st_mode & 0o777, 0o600)
        self.assertEqual(config_store.load_config("lab"), config)
        config_store.rename_config("lab", "renamed")
        renamed = json.loads((root / "sites/renamed.json").read_text())["vms"]["vm1"]
        self.assertEqual(renamed["key_ref"], first["key_ref"])

    def test_legacy_keys_migrate_and_shared_rotation_is_loaded(self) -> None:
        config_store.ensure_config_dir()
        root = Path(self.temporary_directory.name)
        config = make_site()
        config.vms["vm1"].key = "old key"
        (root / "sites/lab.json").write_text(config.model_dump_json())
        self.assertEqual(config_store.load_config("lab"), config)
        config_store.save_config(config_store.load_config("lab"))
        keys = json.loads((root / "keys.json").read_text())
        ref = next(iter(keys["keys"]))
        keys["keys"][ref] = "rotated key"
        (root / "keys.json").write_text(json.dumps(keys))
        loaded = config_store.load_config("lab")
        self.assertEqual(loaded.vms["vm1"].key, "rotated key")
        config_store.save_config(loaded)
        self.assertEqual(len(json.loads((root / "keys.json").read_text())["keys"]), 1)

    def test_missing_or_ambiguous_key_reference_fails(self) -> None:
        config_store.ensure_config_dir()
        root = Path(self.temporary_directory.name)
        data = make_site().model_dump(exclude_none=True)
        data["vms"]["vm1"].pop("key", None)
        data["vms"]["vm1"]["key_ref"] = "missing"
        (root / "sites/lab.json").write_text(json.dumps(data))
        with self.assertRaisesRegex(config_store.ConfigStoreError, "unknown SSH key reference"):
            config_store.load_config("lab")
        data["vms"]["vm1"]["key"] = "inline"
        (root / "sites/lab.json").write_text(json.dumps(data))
        with self.assertRaisesRegex(config_store.ConfigStoreError, "not both"):
            config_store.load_config("lab")

    def test_parallel_site_saves_do_not_lose_keys(self) -> None:
        def save(index):
            config = make_site(f"site-{index}")
            config.vms["vm1"].key = f"private-{index}"
            config_store.save_config(config)
        with ThreadPoolExecutor(max_workers=8) as pool:
            list(pool.map(save, range(16)))
        for index in range(16):
            self.assertEqual(config_store.load_config(f"site-{index}").vms["vm1"].key, f"private-{index}")

    def test_key_write_failure_preserves_existing_site(self) -> None:
        original = make_site()
        original.vms["vm1"].key = "original"
        original = config_store.save_config(original)
        edited = original.model_copy(deep=True)
        edited.vms["vm1"].key = "replacement"
        edited.vms["vm1"].key_ref = None
        with patch.object(config_store.os, "replace", side_effect=OSError("disk failure")):
            with self.assertRaises(OSError):
                config_store.save_config(edited)
        self.assertEqual(config_store.load_config("lab"), original)

    def test_editing_one_vm_does_not_change_shared_key_users(self) -> None:
        original = make_site()
        original.vms["vm1"].key = "shared"
        config_store.save_config(original)
        config_store.save_config(original.model_copy(update={"site": "other"}))
        edited = config_store.load_config("lab")
        edited.vms["vm1"].key = "replacement"
        edited.vms["vm1"].key_ref = None
        config_store.save_config(edited)
        self.assertEqual(config_store.load_config("other").vms["vm1"].key, "shared")
        self.assertEqual(config_store.load_config("lab").vms["vm1"].key, "replacement")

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

    def test_tag_colors_are_shared_persisted_and_can_be_removed(self) -> None:
        self.assertEqual(config_store.load_tag_colors(), {})
        with ThreadPoolExecutor(max_workers=2) as pool:
            list(pool.map(lambda entry: config_store.save_tag_color(*entry), [
                ("Production", "#abcdef"), ("Staging", "#123456"),
            ]))
        self.assertEqual(config_store.load_tag_colors(), {"Production": "#abcdef", "Staging": "#123456"})
        config_store.save_tag_color("Production", "")
        self.assertEqual(config_store.load_tag_colors(), {"Production": "", "Staging": "#123456"})

        with self.assertRaises(config_store.ConfigStoreError):
            config_store.save_tag_color("Staging", "red")
        self.assertEqual(config_store.load_tag_colors(), {"Production": "", "Staging": "#123456"})

    def test_unused_tags_survive_without_a_color(self) -> None:
        config_store.create_tag("New", "#abcdef")
        config_store.save_tag_color("New", "")
        self.assertEqual(config_store.load_tag_colors(), {"New": ""})
        config_store.rename_tag_color("New", "Renamed")
        self.assertEqual(config_store.load_tag_colors(), {"Renamed": ""})
        config_store.delete_tag_color("Renamed")
        self.assertEqual(config_store.load_tag_colors(), {})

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

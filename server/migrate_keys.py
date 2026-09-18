"""Run with python3 -m server.migrate_keys while configuration editing is stopped."""

from . import config_store


def main() -> None:
    # Validate the entire catalog before modifying any site. Each save is atomic
    # and can safely be repeated after an interrupted migration.
    configs = config_store.load_all_configs()
    for config in configs.values():
        config_store.save_config(config)
    print(f"Migrated {len(configs)} site configurations to configs/keys.json")


if __name__ == "__main__":
    main()

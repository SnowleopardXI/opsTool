# Automated test coverage map

The suite keeps external PostgreSQL, Active Directory, SSH, and SFTP systems at the boundary. Unit tests use temporary files and mocks; a failing test stops CI before packaging and release.

| Functional area | Production modules | Automated test files |
| --- | --- | --- |
| Data models and validation | `server/models.py` | `test_models.py` |
| Cross-platform file locking, Windows contention and migration without fcntl | `server/file_lock.py` | `test_file_lock.py` |
| Interactive key migration, content grouping, backups, rollback, and concurrent-edit detection | `server/migrate_keys.py` | `test_migrate_keys.py` |
| Site, script, AD, SSH, and PostgreSQL configuration storage | `server/config_store.py` | `test_config_store.py` |
| Real SQLite persistence, sessions, permissions, rollback and concurrent writes | `server/sqlite_storage.py`, `server/audit.py` | `test_sqlite_storage.py` |
| Authentication, sessions, groups, access rules, and audit helpers | `server/audit.py` | `test_audit.py` |
| API authentication, authorization, redaction, cookies, site canonicalization, and middleware | `server/api/**` | `test_api.py` |
| Application health, OpenAPI security, and WebSocket origin checks | `server/main.py` | `test_main.py` |
| Site, VM, service, and action CRUD plus reference cleanup | `server/main.py`, `server/audit.py` | `test_resource_config_api.py` |
| SSH connection metadata, scripts, private-key export, and debug registry | `server/connection_exports.py`, `server/connection_debug.py` | `test_connections.py` |
| SFTP connection pooling | `server/sftp_pool.py` | `test_connections.py` |
| SSH key normalization and authentication fallback | `server/ssh_client.py` | `test_ssh_client.py` |
| Action script rendering, shared scripts, exit errors, and sudo prompts | `server/executor.py` | `test_executor.py` |
| VM and service health-check command/result handling | `server/health_checks.py` | `test_health_checks.py` |
| Remote text detection, backup, save, and diff behavior | `server/remote_files.py` | `test_remote_files.py` |
| SFTP list, upload, create, rename, and delete behavior | `server/sftp.py` | `test_sftp.py` |
| Service sudo policy across file HTTP routes, sudo authentication, private transfer staging and failure cleanup | `server/api/routers/files.py`, `server/sftp_pool.py`, `server/sftp.py` | `test_file_permissions.py` |
| Structured operation logging and operation-start timestamps | `server/operation_logging.py` | `test_operation_logging.py` |
| Build/version metadata and fallbacks | `server/version.py` | `test_version.py` |
| Browser API calls and authentication-generation race handling | `web-v2/src/shared/api.ts` | `web-v2/src/shared/api.test.ts` |
| Action configuration and per-user variable resolution | `web-v2/src/shared/actionConfig.ts` | `web-v2/src/shared/actionConfig.test.ts` |
| Action execution confirmation target text | `web-v2/src/shared/actionRunConfirmation.ts` | `web-v2/src/shared/actionRunConfirmation.test.ts` |
| VM/service health presentation | `web-v2/src/shared/health.ts` | `web-v2/src/shared/health.test.ts` |
| Remote-file paths, sorting, backups, sizes, and search | `web-v2/src/shared/remoteFileUtils.ts` | `web-v2/src/shared/remoteFileUtils.test.ts` |
| VM and service editor validation and preservation rules | `web-v2/src/siteVmConfig.ts`, `web-v2/src/serviceConfig.ts` | `web-v2/src/siteVmConfig.test.ts`, `web-v2/src/serviceConfig.test.ts` |

Run locally:

```sh
python3 -m unittest discover -s tests -p "test_*.py" -v
npm run test:web
```

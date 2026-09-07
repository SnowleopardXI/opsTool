CREATE TABLE IF NOT EXISTS maintain_tool_users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ad_domain TEXT NOT NULL,
    username TEXT NOT NULL,
    ad_domain_key TEXT NOT NULL,
    username_key TEXT NOT NULL,
    display_name TEXT NOT NULL DEFAULT '',
    department TEXT NOT NULL DEFAULT '',
    company TEXT NOT NULL DEFAULT '',
    mail TEXT NOT NULL DEFAULT '',
    mail_nickname TEXT NOT NULL DEFAULT '',
    is_dev BOOLEAN NOT NULL DEFAULT FALSE,
    is_local_admin BOOLEAN NOT NULL DEFAULT FALSE,
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    provisioned BOOLEAN NOT NULL DEFAULT FALSE,
    password_hash TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f+00:00', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f+00:00', 'now')),
    last_login_at TEXT,
    UNIQUE (ad_domain_key, username_key)
);

CREATE TABLE IF NOT EXISTS maintain_tool_groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    name_key TEXT NOT NULL UNIQUE,
    all_sites BOOLEAN NOT NULL DEFAULT FALSE,
    allow_remote_access BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f+00:00', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f+00:00', 'now'))
);

CREATE TABLE IF NOT EXISTS maintain_tool_group_sites (
    group_id BIGINT NOT NULL REFERENCES maintain_tool_groups(id) ON DELETE CASCADE,
    site TEXT NOT NULL,
    site_key TEXT NOT NULL,
    PRIMARY KEY (group_id, site_key)
);

CREATE TABLE IF NOT EXISTS maintain_tool_user_groups (
    user_id BIGINT NOT NULL REFERENCES maintain_tool_users(id) ON DELETE CASCADE,
    group_id BIGINT NOT NULL REFERENCES maintain_tool_groups(id) ON DELETE RESTRICT,
    PRIMARY KEY (user_id, group_id)
);

CREATE TABLE IF NOT EXISTS maintain_tool_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id BIGINT NOT NULL REFERENCES maintain_tool_users(id) ON DELETE CASCADE,
    token_hash CHAR(64) NOT NULL UNIQUE,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f+00:00', 'now')),
    expires_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f+00:00', 'now')),
    revoked_at TEXT
);

CREATE TABLE IF NOT EXISTS maintain_tool_operation_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id BIGINT REFERENCES maintain_tool_users(id) ON DELETE SET NULL,
    ad_domain TEXT,
    username TEXT,
    method TEXT,
    path TEXT NOT NULL,
    route TEXT,
    resource_type TEXT,
    site TEXT,
    vm TEXT,
    service TEXT,
    target_action TEXT,
    file_path TEXT,
    secondary_file_path TEXT,
    target_user_id BIGINT,
    target_domain TEXT,
    target_username TEXT,
    connection_id TEXT,
    variable_names TEXT NOT NULL DEFAULT '[]',
    exit_code INTEGER,
    client_disconnected BOOLEAN,
    status_code INTEGER NOT NULL,
    success BOOLEAN NOT NULL,
    client_ip TEXT,
    duration_ms INTEGER,
    error_message TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f+00:00', 'now'))
);

CREATE TABLE IF NOT EXISTS maintain_tool_announcements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    author_id INTEGER REFERENCES maintain_tool_users(id) ON DELETE SET NULL,
    author_name TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f+00:00', 'now'))
);

CREATE TABLE IF NOT EXISTS maintain_tool_announcement_reads (
    announcement_id INTEGER NOT NULL REFERENCES maintain_tool_announcements(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES maintain_tool_users(id) ON DELETE CASCADE,
    read_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f+00:00', 'now')),
    PRIMARY KEY (announcement_id, user_id)
);

CREATE INDEX IF NOT EXISTS maintain_tool_announcements_order
    ON maintain_tool_announcements (created_at, id);

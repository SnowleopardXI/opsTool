CREATE TABLE IF NOT EXISTS maintain_tool_announcements (
    id BIGSERIAL PRIMARY KEY,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    author_id BIGINT REFERENCES maintain_tool_users(id) ON DELETE SET NULL,
    author_name TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS maintain_tool_announcement_reads (
    announcement_id BIGINT NOT NULL REFERENCES maintain_tool_announcements(id) ON DELETE CASCADE,
    user_id BIGINT NOT NULL REFERENCES maintain_tool_users(id) ON DELETE CASCADE,
    read_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (announcement_id, user_id)
);

CREATE INDEX IF NOT EXISTS maintain_tool_announcements_order
    ON maintain_tool_announcements (created_at, id);

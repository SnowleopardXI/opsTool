CREATE INDEX IF NOT EXISTS maintain_tool_user_groups_group_idx
    ON maintain_tool_user_groups (group_id, user_id);

CREATE INDEX IF NOT EXISTS maintain_tool_sessions_active_idx
    ON maintain_tool_sessions (token_hash, expires_at)
    WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS maintain_tool_operation_logs_created_idx
    ON maintain_tool_operation_logs (created_at DESC);

CREATE INDEX IF NOT EXISTS maintain_tool_operation_logs_user_idx
    ON maintain_tool_operation_logs (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS maintain_tool_operation_logs_file_idx
    ON maintain_tool_operation_logs (file_path, created_at DESC)
    WHERE file_path IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS maintain_tool_users_local_admin_idx
    ON maintain_tool_users ((is_local_admin))
    WHERE is_local_admin = TRUE;

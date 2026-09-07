CREATE TABLE IF NOT EXISTS maintain_tool_user_action_variable_values (
    user_id BIGINT NOT NULL REFERENCES maintain_tool_users(id) ON DELETE CASCADE,
    site TEXT NOT NULL,
    vm TEXT NOT NULL,
    service TEXT NOT NULL,
    target_action TEXT NOT NULL,
    variables TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f+00:00', 'now')),
    PRIMARY KEY (user_id, site, vm, service, target_action),
    CHECK (json_type(variables) = 'object')
);

CREATE INDEX IF NOT EXISTS maintain_tool_user_action_variable_values_user_idx
    ON maintain_tool_user_action_variable_values (user_id, updated_at DESC);

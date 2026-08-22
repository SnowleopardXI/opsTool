CREATE TABLE IF NOT EXISTS maintain_tool_user_action_variable_values (
    user_id BIGINT NOT NULL REFERENCES maintain_tool_users(id) ON DELETE CASCADE,
    site TEXT NOT NULL,
    vm TEXT NOT NULL,
    service TEXT NOT NULL,
    target_action TEXT NOT NULL,
    variables JSONB NOT NULL DEFAULT '{}'::JSONB,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, site, vm, service, target_action),
    CHECK (jsonb_typeof(variables) = 'object')
);

CREATE INDEX IF NOT EXISTS maintain_tool_user_action_variable_values_user_idx
    ON maintain_tool_user_action_variable_values (user_id, updated_at DESC);

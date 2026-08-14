-- Optional indexes for the Grafana POST-only audit dashboard.
-- Run this file directly with psql; CREATE INDEX CONCURRENTLY cannot run in a transaction block.

CREATE INDEX CONCURRENTLY IF NOT EXISTS maintain_tool_operation_logs_post_site_user_created_idx
    ON maintain_tool_operation_logs (site, username, created_at DESC)
    WHERE method = 'POST';

CREATE INDEX CONCURRENTLY IF NOT EXISTS maintain_tool_operation_logs_post_user_created_idx
    ON maintain_tool_operation_logs (username, created_at DESC)
    WHERE method = 'POST';

ALTER TABLE maintain_tool_groups ADD COLUMN allow_oss_access INTEGER NOT NULL DEFAULT 0;
ALTER TABLE maintain_tool_groups ADD COLUMN oss_read_only INTEGER NOT NULL DEFAULT 0;

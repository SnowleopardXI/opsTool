ALTER TABLE maintain_tool_groups ADD COLUMN allow_file_access BOOLEAN NOT NULL DEFAULT FALSE;
UPDATE maintain_tool_groups SET allow_file_access = allow_remote_access WHERE NOT navigation_only;

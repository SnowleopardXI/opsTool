DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'maintain_tool_groups'
          AND column_name = 'allow_file_access'
    ) THEN
        ALTER TABLE maintain_tool_groups ADD COLUMN allow_file_access BOOLEAN NOT NULL DEFAULT FALSE;
        UPDATE maintain_tool_groups SET allow_file_access = allow_remote_access WHERE NOT navigation_only;
    END IF;
END $$;

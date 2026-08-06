ALTER TABLE maintain_tool_users
    ADD COLUMN IF NOT EXISTS display_name TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS department TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS company TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS mail TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS mail_nickname TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS is_dev BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS is_local_admin BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS enabled BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS provisioned BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS password_hash TEXT,
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE maintain_tool_users
    ALTER COLUMN last_login_at DROP NOT NULL,
    ALTER COLUMN enabled SET DEFAULT FALSE;

ALTER TABLE maintain_tool_operation_logs
    ADD COLUMN IF NOT EXISTS route TEXT,
    ADD COLUMN IF NOT EXISTS resource_type TEXT,
    ADD COLUMN IF NOT EXISTS site TEXT,
    ADD COLUMN IF NOT EXISTS vm TEXT,
    ADD COLUMN IF NOT EXISTS service TEXT,
    ADD COLUMN IF NOT EXISTS target_action TEXT,
    ADD COLUMN IF NOT EXISTS file_path TEXT,
    ADD COLUMN IF NOT EXISTS secondary_file_path TEXT,
    ADD COLUMN IF NOT EXISTS target_user_id BIGINT,
    ADD COLUMN IF NOT EXISTS target_domain TEXT,
    ADD COLUMN IF NOT EXISTS target_username TEXT,
    ADD COLUMN IF NOT EXISTS connection_id TEXT,
    ADD COLUMN IF NOT EXISTS variable_names TEXT[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS exit_code INTEGER,
    ADD COLUMN IF NOT EXISTS client_disconnected BOOLEAN;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'maintain_tool_operation_logs'
          AND column_name = 'details'
    ) THEN
        EXECUTE $migration$
            UPDATE maintain_tool_operation_logs
            SET route = COALESCE(route, details->>'route'),
                site = COALESCE(
                    site,
                    details->>'site',
                    details #>> '{path_params,site}',
                    (
                        SELECT item->>1
                        FROM jsonb_array_elements(COALESCE(details->'query', '[]'::JSONB)) AS item
                        WHERE item->>0 = 'site'
                        LIMIT 1
                    )
                ),
                vm = COALESCE(
                    vm,
                    details->>'vm',
                    details #>> '{path_params,vm}',
                    (
                        SELECT item->>1
                        FROM jsonb_array_elements(COALESCE(details->'query', '[]'::JSONB)) AS item
                        WHERE item->>0 = 'vm'
                        LIMIT 1
                    )
                ),
                service = COALESCE(
                    service,
                    details->>'service',
                    details #>> '{path_params,service}'
                ),
                target_action = COALESCE(
                    target_action,
                    details->>'action',
                    details #>> '{path_params,action}'
                ),
                target_user_id = COALESCE(
                    target_user_id,
                    CASE
                        WHEN COALESCE(details #>> '{path_params,user_id}', '') ~ '^[0-9]+$'
                        THEN (details #>> '{path_params,user_id}')::BIGINT
                        ELSE NULL
                    END
                ),
                connection_id = COALESCE(
                    connection_id,
                    details #>> '{path_params,connection_id}'
                ),
                exit_code = COALESCE(
                    exit_code,
                    CASE
                        WHEN COALESCE(details->>'exit_code', '') ~ '^-?[0-9]+$'
                        THEN (details->>'exit_code')::INTEGER
                        ELSE NULL
                    END
                ),
                client_disconnected = COALESCE(
                    client_disconnected,
                    CASE
                        WHEN details ? 'client_disconnected'
                        THEN (details->>'client_disconnected')::BOOLEAN
                        ELSE NULL
                    END
                ),
                variable_names = CASE
                    WHEN jsonb_typeof(details->'variable_names') = 'array'
                    THEN ARRAY(
                        SELECT jsonb_array_elements_text(details->'variable_names')
                    )
                    ELSE variable_names
                END,
                resource_type = COALESCE(
                    resource_type,
                    CASE
                        WHEN action = 'websocket.execute' THEN 'action'
                        WHEN action LIKE 'websocket.%shell' THEN 'shell'
                        WHEN action LIKE 'authentication.%' OR path LIKE '/api/auth/%'
                            THEN 'authentication'
                        WHEN path LIKE '/api/sftp/%' THEN 'remote_file'
                        WHEN path LIKE '/api/remote-file/%' THEN 'remote_file'
                        WHEN path LIKE '/api/users%' THEN 'user'
                        WHEN path LIKE '/api/configs%' THEN 'config'
                        WHEN path LIKE '/api/scripts%' THEN 'script'
                        WHEN path LIKE '/api/debug/connections%' THEN 'connection'
                        WHEN path LIKE '/api/audit/%' THEN 'audit'
                        ELSE 'request'
                    END
                )
            WHERE details IS NOT NULL
        $migration$;
        EXECUTE 'ALTER TABLE maintain_tool_operation_logs DROP COLUMN details';
    END IF;
END
$$;

ALTER TABLE maintain_tool_operation_logs
    DROP COLUMN IF EXISTS action,
    DROP COLUMN IF EXISTS user_agent;

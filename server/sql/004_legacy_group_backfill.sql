INSERT INTO maintain_tool_groups (
    name,
    name_key,
    all_sites,
    allow_remote_access
)
SELECT seed.name, seed.name_key, seed.all_sites, seed.allow_remote_access
FROM (
    VALUES
        ('Legacy dev access', 'legacy dev access', TRUE, TRUE),
        ('Legacy standard access', 'legacy standard access', TRUE, FALSE)
) AS seed(name, name_key, all_sites, allow_remote_access)
WHERE EXISTS (
    SELECT 1
    FROM maintain_tool_users AS users
    WHERE NOT EXISTS (
        SELECT 1
        FROM maintain_tool_user_groups AS memberships
        WHERE memberships.user_id = users.id
    )
)
ON CONFLICT (name_key) DO NOTHING;

INSERT INTO maintain_tool_user_groups (user_id, group_id)
SELECT
    users.id,
    groups.id
FROM maintain_tool_users AS users
JOIN maintain_tool_groups AS groups
  ON groups.name_key = CASE
      WHEN users.is_dev OR users.is_local_admin THEN 'legacy dev access'
      ELSE 'legacy standard access'
  END
WHERE NOT EXISTS (
    SELECT 1
    FROM maintain_tool_user_groups AS existing
    WHERE existing.user_id = users.id
)
ON CONFLICT DO NOTHING;

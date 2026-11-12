"""
# code is far away from bugs with Hatsune Miku protecting
# With Miku's leek and song, bugs fade into silence.

Miku Guardian in VsCode
              39       39
             ┏┓       ┏┓
            ┏┛┻━━━━━━━┛┻┓
        ♪━━━┫   ◕   ◕   ┣━━━♪
            ┃     ▽     ┃
            ┃  ネギ ミク ┃
            ┗━┓       ┏━┛
              ┃       ┗━━━━━┓
              ┃  Sing Code  ┣━┓
              ┃  Kill BUGs  ┏━┛
              ┃  Build OK   ┃
              ┗┓┓┏━━━━━━━┳┓┏┛
               ┃┫┫       ┃┫┫
               ┗┻┛       ┗┻┛

        ♪ Miku Miku ni shite ageru ♪
"""
"""Swagger tag names and display metadata."""

AUTH = "Authentication"
USERS = "User Management"
GROUPS = "Group Management"
AD_CONFIG = "Active Directory"
CONFIGS = "Configuration"
HEALTH = "Health Checks"
CONNECTIONS = "Connection Management"
FILES = "Remote Files"
OSS = "Object Storage"
AUDIT = "Audit Logs"
SYSTEM = "System"


OPENAPI_TAGS = [
    {"name": AUTH, "description": "Login, Bearer session tokens, and the current authenticated user."},
    {"name": USERS, "description": "Authorize users, update permissions, and synchronize AD profiles."},
    {"name": GROUPS, "description": "Manage groups, site scopes, and remote-access permissions."},
    {"name": AD_CONFIG, "description": "Configure the Active Directory service connection."},
    {"name": CONFIGS, "description": "Manage site configurations and shared action scripts."},
    {"name": HEALTH, "description": "Run site, VM, and service health checks."},
    {"name": CONNECTIONS, "description": "Inspect and close SSH/SFTP connections or export connection details."},
    {"name": FILES, "description": "Browse, transfer, edit, and compare remote files."},
    {"name": OSS, "description": "Manage per-site S3-compatible instances and isolated user connections."},
    {"name": AUDIT, "description": "Query operation audit records."},
    {"name": SYSTEM, "description": "Inspect service status, feature mode, and version information."},
]

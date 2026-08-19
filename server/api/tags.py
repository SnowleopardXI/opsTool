"""Swagger tag names and display metadata."""

AUTH = "认证"
USERS = "用户管理"
GROUPS = "用户组管理"
AD_CONFIG = "AD 配置"
CONFIGS = "配置管理"
HEALTH = "健康检查"
CONNECTIONS = "连接管理"
FILES = "远程文件"
AUDIT = "审计日志"
SYSTEM = "系统"


OPENAPI_TAGS = [
    {"name": AUTH, "description": "登录、会话 Cookie 和当前用户。"},
    {"name": USERS, "description": "授权用户、更新权限和同步 AD 用户资料。"},
    {"name": GROUPS, "description": "用户组、站点范围和远程访问授权。"},
    {"name": AD_CONFIG, "description": "Active Directory 服务连接配置。"},
    {"name": CONFIGS, "description": "站点配置和共享操作脚本。"},
    {"name": HEALTH, "description": "站点、虚拟机和服务健康检查。"},
    {"name": CONNECTIONS, "description": "SSH/SFTP 连接状态、关闭操作和连接资料导出。"},
    {"name": FILES, "description": "远程文件浏览、传输、编辑和比较。"},
    {"name": AUDIT, "description": "操作审计记录查询。"},
    {"name": SYSTEM, "description": "服务状态、功能模式和版本信息。"},
]

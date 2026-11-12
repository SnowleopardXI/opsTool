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
from __future__ import annotations

from datetime import datetime
from typing import Dict, Literal, Optional, Union

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator, model_serializer


class LocalAdminConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    username: str = Field(default="admin", min_length=1, max_length=256)
    password: str = Field(default="", max_length=1024)
    display_name: str = Field(default="Local Administrator", min_length=1, max_length=256)


class AdApiConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    auth_url: str = Field(default="https://ad-dc-1.lab/auth/token", min_length=1)
    user_url: str = Field(default="https://ad-dc-1.lab/auth/getaduser/", min_length=1)
    verify_ssl: bool = True
    timeout_seconds: float = Field(default=10.0, gt=0)


class SshRuntimeConfig(BaseModel):
    """Runtime SSH/SFTP timing values loaded from configs/ssh.json."""

    model_config = ConfigDict(extra="forbid")

    connect_timeout_seconds: float = Field(default=30.0, gt=0)
    banner_timeout_seconds: float = Field(default=30.0, gt=0)
    auth_timeout_seconds: float = Field(default=30.0, gt=0)
    channel_open_timeout_seconds: float = Field(default=30.0, gt=0)
    channel_request_timeout_seconds: float = Field(default=30.0, gt=0)
    channel_io_timeout_seconds: float = Field(default=60.0, gt=0)
    sftp_channel_open_timeout_seconds: float = Field(default=30.0, gt=0)
    sftp_channel_timeout_seconds: float = Field(default=60.0, gt=0)
    sftp_pool_idle_seconds: int = Field(default=60, ge=5, description="Legacy compatibility setting; SFTP uses ssh_page_idle_timeout_seconds.")
    ssh_page_idle_timeout_seconds: int = Field(default=600, ge=1)
    ssh_page_idle_prompt_timeout_seconds: int = Field(default=60, ge=1)
    remote_command_timeout_seconds: float = Field(default=60.0, gt=0)
    keygen_timeout_seconds: float = Field(default=15.0, gt=0)
    keepalive_seconds: int = Field(default=30, ge=0)
    poll_interval_seconds: float = Field(default=0.2, gt=0, le=5)
    allow_private_key_export: bool = False


class SQLiteConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    path: str = Field(default="data/maintain-tool.sqlite3", min_length=1)
    local_admin: LocalAdminConfig


class PostgresConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    host: str = Field(min_length=1)
    port: int = Field(default=5432, ge=1, le=65535)
    database: str = Field(min_length=1)
    user: str = Field(min_length=1)
    password: str = ""
    ssl: bool = False
    min_pool_size: int = Field(default=1, ge=1)
    max_pool_size: int = Field(default=10, ge=1)
    command_timeout_seconds: float = Field(default=15, gt=0)
    local_admin: LocalAdminConfig

    @model_validator(mode="after")
    def validate_pool_sizes(self) -> "PostgresConfig":
        if self.min_pool_size > self.max_pool_size:
            raise ValueError("min_pool_size must not exceed max_pool_size")
        return self


class LoginRequest(BaseModel):
    dc: str = Field(min_length=1, max_length=128)
    name: str = Field(min_length=1, max_length=256)
    pwd: str = Field(min_length=1, max_length=1024)


class AuthUserResponse(BaseModel):
    id: int
    dc: str
    name: str
    display_name: str
    is_dev: bool
    is_local_admin: bool
    all_sites: bool
    remote_access_all_sites: bool
    read_only: bool = False
    file_access_all_sites: bool = False
    file_access_sites: list[str] = Field(default_factory=list)
    oss_access_all_sites: bool = False
    oss_access_sites: list[str] = Field(default_factory=list)
    oss_read_only_all_sites: bool = False
    oss_read_only_sites: list[str] = Field(default_factory=list)
    sites: list[str] = Field(default_factory=list)
    remote_access_sites: list[str] = Field(default_factory=list)
    navigation_all_sites: bool = False
    navigation_sites: list[str] = Field(default_factory=list)


class LoginResponse(AuthUserResponse):
    access_token: str
    token_type: str = "bearer"


class AdUserProfile(BaseModel):
    sAMAccountName: str
    displayName: str = ""
    department: str = ""
    company: str = ""
    mail: str = ""
    mailNickname: str = ""
    dc: str


class UserCreateRequest(BaseModel):
    dc: str = Field(min_length=1, max_length=128)
    name: str = Field(min_length=1, max_length=256)
    is_dev: bool = False
    group_ids: list[int] = Field(min_length=1)


class UserUpdateRequest(BaseModel):
    is_dev: Optional[bool] = None
    enabled: Optional[bool] = None
    password: Optional[str] = Field(default=None, min_length=8, max_length=1024)
    group_ids: Optional[list[int]] = Field(default=None, min_length=1)

    @model_validator(mode="after")
    def require_update(self) -> "UserUpdateRequest":
        if self.is_dev is None and self.enabled is None and self.password is None and self.group_ids is None:
            raise ValueError("at least one user field must be provided")
        return self


class UserResponse(BaseModel):
    id: int
    dc: str
    name: str
    display_name: str
    department: str
    company: str
    mail: str
    mail_nickname: str
    is_dev: bool
    is_local_admin: bool
    enabled: bool
    provisioned: bool
    group_ids: list[int] = Field(default_factory=list)
    created_at: datetime
    updated_at: datetime
    last_login_at: Optional[datetime] = None


class GroupCreateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=256)
    all_sites: bool = False
    sites: list[str] = Field(default_factory=list)
    allow_remote_access: bool = False
    allow_file_access: bool = False
    allow_oss_access: bool = False
    oss_read_only: bool = False
    read_only: bool = False
    navigation_only: bool = False


class GroupUpdateRequest(GroupCreateRequest):
    pass


class GroupResponse(BaseModel):
    id: int
    name: str
    all_sites: bool
    sites: list[str] = Field(default_factory=list)
    allow_remote_access: bool
    allow_file_access: bool = False
    allow_oss_access: bool = False
    oss_read_only: bool = False
    read_only: bool = False
    navigation_only: bool = False
    user_count: int = 0
    created_at: datetime
    updated_at: datetime


class AuditLogEntry(BaseModel):
    id: int
    user_id: Optional[int] = None
    ad_domain: Optional[str] = None
    username: Optional[str] = None
    method: Optional[str] = None
    path: str
    route: Optional[str] = None
    resource_type: Optional[str] = None
    site: Optional[str] = None
    vm: Optional[str] = None
    service: Optional[str] = None
    target_action: Optional[str] = None
    file_path: Optional[str] = None
    secondary_file_path: Optional[str] = None
    target_user_id: Optional[int] = None
    target_domain: Optional[str] = None
    target_username: Optional[str] = None
    connection_id: Optional[str] = None
    variable_names: list[str] = Field(default_factory=list)
    exit_code: Optional[int] = None
    client_disconnected: Optional[bool] = None
    status_code: int
    success: bool
    client_ip: Optional[str] = None
    duration_ms: Optional[int] = None
    error_message: Optional[str] = None
    created_at: datetime


class ActionConfig(BaseModel):
    script: str = ""
    script_id: Optional[str] = None
    variables: Dict[str, str] = Field(default_factory=dict)


class UserActionVariableValues(BaseModel):
    site: str
    vm: str
    service: str
    action: str
    variables: Dict[str, str] = Field(default_factory=dict)


class SharedScript(BaseModel):
    id: str
    name: str
    body: str = ""


class ScriptsConfig(BaseModel):
    scripts: list[SharedScript] = Field(default_factory=list)


class HealthCheckConfig(BaseModel):
    script: str = ""
    script_id: Optional[str] = None
    variables: Dict[str, str] = Field(default_factory=dict)
    timeout_seconds: int = Field(default=10, ge=1, le=300)


class ServiceConfig(BaseModel):
    location: str = Field(default=".", description="Remote working directory for actions")
    use_sudo: bool = Field(default=False, description="Run actions and all service file operations through sudo")
    health_check: Optional[HealthCheckConfig] = None
    actions: Dict[str, Union[str, ActionConfig]] = Field(default_factory=dict)


class VMConfig(BaseModel):
    ip: str
    user: str
    port: int = 22
    password: Optional[str] = None
    key: Optional[str] = None
    putty_key: Optional[str] = None
    key_ref: Optional[str] = None
    putty_key_ref: Optional[str] = None

    @model_serializer(mode="wrap")
    def serialize_key_references(self, handler):
        data = handler(self)
        for name in ("key", "putty_key"):
            if getattr(self, f"{name}_ref"):
                data.pop(name, None)
        return data

    jump_site: Optional[str] = None
    jump_vm: Optional[str] = None
    health_check: Optional[HealthCheckConfig] = None
    services: Dict[str, ServiceConfig] = Field(default_factory=dict)

    @field_validator("jump_site", "jump_vm")
    @classmethod
    def normalize_jump_reference(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        normalized = value.strip()
        if not normalized:
            return None
        if "/" in normalized or normalized in {".", ".."}:
            raise ValueError("jump_site and jump_vm must be valid resource names")
        return normalized

    @model_validator(mode="after")
    def validate_jump_reference(self) -> "VMConfig":
        if self.jump_site and not self.jump_vm:
            raise ValueError("jump_site requires jump_vm")
        return self


class SiteLink(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    url: str = Field(min_length=1, max_length=2048)

    @field_validator("name", "url")
    @classmethod
    def validate_text(cls, value: str, info) -> str:
        value = value.strip()
        if not value:
            raise ValueError("must not be blank")
        if info.field_name == "url":
            from urllib.parse import urlsplit
            parsed = urlsplit(value)
            if parsed.scheme not in {"http", "https"} or not parsed.hostname or any(c.isspace() for c in value):
                raise ValueError("URL must be an absolute HTTP or HTTPS URL")
        return value


class SiteLinkGroup(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    links: list[SiteLink] = Field(default_factory=list, max_length=200)

    @field_validator("name")
    @classmethod
    def validate_name(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("group name must not be blank")
        return value.strip()


class SiteLinksUpdateRequest(BaseModel):
    link_groups: list[SiteLinkGroup] = Field(default_factory=list, max_length=100)


class OssInstanceInfo(BaseModel):
    endpoint: str = Field(min_length=1, max_length=2048)
    bucket: str = Field(default="", max_length=63, pattern=r"^(?:[a-z0-9][a-z0-9.-]{1,61}[a-z0-9])?$")
    region: str = Field(default="us-east-1", min_length=1, max_length=100)
    path_style: bool = True
    verify_ssl: bool = True

    @field_validator("endpoint")
    @classmethod
    def validate_endpoint(cls, value: str) -> str:
        from urllib.parse import urlsplit
        value = value.strip().rstrip("/")
        parsed = urlsplit(value)
        if (parsed.scheme not in {"http", "https"} or not parsed.hostname
                or parsed.username is not None or parsed.password is not None
                or parsed.path or parsed.query or parsed.fragment
                or any(c.isspace() for c in value)):
            raise ValueError("Endpoint must be an HTTP(S) origin without credentials or a path")
        try:
            parsed.port
        except ValueError as exc:
            raise ValueError("Endpoint port is invalid") from exc
        return value

    @field_validator("region", mode="before")
    @classmethod
    def validate_region(cls, value: str) -> str:
        if isinstance(value, str):
            return value.strip() or "us-east-1"
        return value


class OssInstanceConfig(OssInstanceInfo):
    access_key: str = Field(min_length=1, max_length=1024, repr=False)
    secret_key: str = Field(min_length=1, max_length=4096, repr=False)


class OssInstanceUpdate(OssInstanceInfo):
    access_key: str = Field(default="", max_length=1024, repr=False)
    secret_key: str = Field(default="", max_length=4096, repr=False)


class OssBatchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: Literal["query", "download", "delete"]
    bucket: str = Field(min_length=3, max_length=63, pattern=r"^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$")
    keys: list[str] = Field(min_length=1, max_length=10000)
    prefix: str = Field(default="", max_length=1024)
    latest_json: bool = True
    selection: bool = False

    @field_validator("keys")
    @classmethod
    def validate_keys(cls, values: list[str]) -> list[str]:
        if any(not value or "\0" in value or len(value.encode("utf-8")) > 1024 for value in values):
            raise ValueError("Each object key or folder must be nonempty and at most 1024 bytes")
        return values

    @model_validator(mode="after")
    def validate_action(self) -> "OssBatchRequest":
        if self.action == "delete" and not self.selection:
            raise ValueError("Bulk deletion requires an explicit object selection")
        if not self.selection and any(not value.strip() for value in self.keys):
            raise ValueError("Batch paths must not be blank")
        if self.prefix and not self.prefix.endswith("/"):
            self.prefix += "/"
        return self


class OssDisconnectRequest(BaseModel):
    site: str
    instance: str


class OssBucketRequest(BaseModel):
    bucket: str = Field(min_length=3, max_length=63, pattern=r"^[a-z0-9][a-z0-9.-]*[a-z0-9]$")


class SiteConfig(BaseModel):
    site: str
    tag: str = Field(default="", max_length=100)
    vms: Dict[str, VMConfig] = Field(default_factory=dict)
    link_groups: list[SiteLinkGroup] = Field(default_factory=list, max_length=100)
    oss_instances: Dict[str, OssInstanceConfig] = Field(default_factory=dict, max_length=100)

    @field_validator("oss_instances")
    @classmethod
    def validate_oss_instance_names(cls, value: Dict[str, OssInstanceConfig]) -> Dict[str, OssInstanceConfig]:
        for name in value:
            if (not name.strip() or name != name.strip() or len(name) > 100
                    or any(c in name for c in "/\\") or name in {".", ".."}):
                raise ValueError("OSS instance names must be non-empty resource names of at most 100 characters")
        return value

    @field_validator("tag")
    @classmethod
    def normalize_tag(cls, value: str) -> str:
        return value.strip()

    @field_validator("vms")
    @classmethod
    def validate_vm_names(cls, value: Dict[str, VMConfig]) -> Dict[str, VMConfig]:
        for vm_name in value:
            if vm_name != vm_name.strip() or not vm_name or "/" in vm_name or vm_name in {".", ".."}:
                raise ValueError("VM names must be non-empty URL path segments and cannot be '.' or '..'")
        return value

    @model_validator(mode="after")
    def validate_jump_vms(self) -> "SiteConfig":
        for vm_name, vm in self.vms.items():
            if not vm.jump_vm:
                continue
            jump_site = vm.jump_site or self.site
            if jump_site == self.site and vm.jump_vm == vm_name:
                raise ValueError(f"VM '{vm_name}' cannot use itself as jump_vm")
            if jump_site != self.site:
                continue
            jump_vm = self.vms.get(vm.jump_vm)
            if jump_vm is None:
                raise ValueError(f"jump_vm '{vm.jump_vm}' for VM '{vm_name}' does not exist in this site")
            if jump_vm.jump_vm:
                raise ValueError(f"jump_vm '{vm.jump_vm}' for VM '{vm_name}' must be directly reachable")
        return self


class SiteRenameRequest(BaseModel):
    new_site: str


class SiteTagUpdateRequest(BaseModel):
    tag: str = Field(default="", max_length=100)

    @field_validator("tag")
    @classmethod
    def normalize_tag(cls, value: str) -> str:
        return value.strip()


class SiteTagColorUpdateRequest(BaseModel):
    color: str = Field(pattern=r"^(?:#[0-9a-fA-F]{6})?$")


class TagCreateRequest(SiteTagColorUpdateRequest):
    tag: str = Field(min_length=1, max_length=100)

    @field_validator("tag")
    @classmethod
    def normalize_name(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("tag must not be blank")
        return value.strip()


class TagRenameRequest(BaseModel):
    tag: str
    new_tag: str = Field(min_length=1, max_length=100)

    @field_validator("new_tag")
    @classmethod
    def normalize_new_name(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("tag must not be blank")
        return value.strip()


class TagNameRequest(BaseModel):
    tag: str


class TagColorRequest(SiteTagColorUpdateRequest):
    tag: str


class TagInfo(BaseModel):
    name: str
    color: str = ""
    site_count: int = 0


class VMRenameRequest(BaseModel):
    new_vm: str
    config: VMConfig


class ServiceRenameRequest(BaseModel):
    new_service: str
    config: ServiceConfig


class ActionRenameRequest(BaseModel):
    new_action: str
    config: Union[str, ActionConfig]


class CombinedConfigsResponse(BaseModel):
    configs: Dict[str, SiteConfig] = Field(default_factory=dict)
    scripts: ScriptsConfig = Field(default_factory=ScriptsConfig)
    tag_colors: Dict[str, str] = Field(default_factory=dict)
    tags: list[TagInfo] = Field(default_factory=list)


class ConsoleStateResponse(BaseModel):
    combined: CombinedConfigsResponse
    action_variable_values: list[UserActionVariableValues] = Field(default_factory=list)


class VMConnectionInfo(BaseModel):
    site: str
    vm: str
    host: str
    port: int
    user: str
    uri: str
    authentication_methods: list[str] = Field(default_factory=list)
    has_password: bool = False
    key_formats: list[str] = Field(default_factory=list)
    commands: Dict[str, str] = Field(default_factory=dict)
    downloads: Dict[str, str] = Field(default_factory=dict)


class ConfigSummary(BaseModel):
    site: str
    tag: str = ""
    vm_count: int
    service_count: int
    action_count: int


class ExecuteRequest(BaseModel):
    site: str
    vm: str
    service: str
    action: str


class ServiceHealthResult(BaseModel):
    site: str
    vm: str
    service: str
    status: str
    checked_at: str
    exit_code: Optional[int] = None
    duration_seconds: Optional[int] = None
    output: str = ""
    error: str = ""


class VMHealthResult(BaseModel):
    site: str
    vm: str
    status: str
    checked_at: str
    exit_code: Optional[int] = None
    duration_seconds: Optional[int] = None
    output: str = ""
    error: str = ""


class HealthChecksResponse(BaseModel):
    vms: list[VMHealthResult] = Field(default_factory=list)
    services: list[ServiceHealthResult] = Field(default_factory=list)


class FileOperationContext(BaseModel):
    service: Optional[str] = None


class SftpListRequest(FileOperationContext):
    site: str
    vm: str
    path: str = "."


class SftpDisconnectRequest(BaseModel):
    site: str
    vm: str


class SftpDownloadRequest(FileOperationContext):
    site: str
    vm: str
    remote_path: str
    local_name: Optional[str] = None


class SftpRenameRequest(FileOperationContext):
    site: str
    vm: str
    remote_path: str
    new_name: str


class SftpCreateRequest(FileOperationContext):
    site: str
    vm: str
    parent_dir: str = "."
    name: str
    kind: str = "file"


class SftpDeleteRequest(FileOperationContext):
    site: str
    vm: str
    remote_path: str


class RemoteFileReadRequest(FileOperationContext):
    site: str
    vm: str
    remote_path: str
    force_text: bool = False


class RemoteFileSaveRequest(FileOperationContext):
    site: str
    vm: str
    remote_path: str
    content: str
    use_sudo: bool = False


class RemoteFileDiffRequest(FileOperationContext):
    site: str
    vm: str
    left_path: str
    right_path: str


class RemoteFileDiffContentRequest(FileOperationContext):
    site: str
    vm: str
    left_path: str
    right_label: str
    content: str


class RemoteFileContent(BaseModel):
    path: str
    content: str
    size: int
    modified_at: Optional[int] = None
    is_utf8: bool = True
    requires_confirmation: bool = False
    preview_bytes_hex: Optional[str] = None
    preview_text: Optional[str] = None


class RemoteFileSaveResult(BaseModel):
    path: str
    backup_path: Optional[str] = None
    size: int


class RemoteFileDiffResult(BaseModel):
    left_path: str
    right_path: str
    diff: str


class SftpEntry(BaseModel):
    name: str
    path: str
    is_dir: bool
    size: int
    modified_at: Optional[int] = None
    is_symlink: bool = False
    symlink_target: Optional[str] = None


class DownloadResult(BaseModel):
    local_path: str
    size: int

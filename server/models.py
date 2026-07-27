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
from typing import Dict, Optional, Union

from pydantic import BaseModel, ConfigDict, Field, model_validator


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
    dc: str
    name: str


class AuditLogEntry(BaseModel):
    id: int
    user_id: Optional[int] = None
    ad_domain: Optional[str] = None
    username: Optional[str] = None
    action: str
    method: Optional[str] = None
    path: str
    status_code: int
    success: bool
    client_ip: Optional[str] = None
    user_agent: Optional[str] = None
    duration_ms: Optional[int] = None
    details: Dict[str, object] = Field(default_factory=dict)
    error_message: Optional[str] = None
    created_at: datetime


class ActionConfig(BaseModel):
    script: str = ""
    script_id: Optional[str] = None
    variables: Dict[str, str] = Field(default_factory=dict)


class SharedScript(BaseModel):
    id: str
    name: str
    body: str = ""


class ScriptsConfig(BaseModel):
    scripts: list[SharedScript] = Field(default_factory=list)


class HealthCheckConfig(BaseModel):
    script: str = ""
    variables: Dict[str, str] = Field(default_factory=dict)
    timeout_seconds: int = Field(default=10, ge=1, le=300)


class ServiceConfig(BaseModel):
    location: str = Field(default=".", description="Remote working directory for actions")
    use_sudo: bool = Field(default=False, description="Save remote files through sudo")
    health_check: Optional[HealthCheckConfig] = None
    actions: Dict[str, Union[str, ActionConfig]] = Field(default_factory=dict)


class VMConfig(BaseModel):
    ip: str
    user: str
    port: int = 22
    password: Optional[str] = None
    key: Optional[str] = None
    health_check: Optional[HealthCheckConfig] = None
    services: Dict[str, ServiceConfig] = Field(default_factory=dict)


class SiteConfig(BaseModel):
    site: str
    vms: Dict[str, VMConfig] = Field(default_factory=dict)


class CombinedConfigsResponse(BaseModel):
    configs: Dict[str, SiteConfig] = Field(default_factory=dict)
    scripts: ScriptsConfig = Field(default_factory=ScriptsConfig)


class ConfigSummary(BaseModel):
    site: str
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


class SftpListRequest(BaseModel):
    site: str
    vm: str
    path: str = "."


class SftpDownloadRequest(BaseModel):
    site: str
    vm: str
    remote_path: str
    local_name: Optional[str] = None


class SftpRenameRequest(BaseModel):
    site: str
    vm: str
    remote_path: str
    new_name: str


class SftpCreateRequest(BaseModel):
    site: str
    vm: str
    parent_dir: str = "."
    name: str
    kind: str = "file"


class SftpDeleteRequest(BaseModel):
    site: str
    vm: str
    remote_path: str


class RemoteFileReadRequest(BaseModel):
    site: str
    vm: str
    remote_path: str
    force_text: bool = False


class RemoteFileSaveRequest(BaseModel):
    site: str
    vm: str
    remote_path: str
    content: str
    use_sudo: bool = False


class RemoteFileDiffRequest(BaseModel):
    site: str
    vm: str
    left_path: str
    right_path: str


class RemoteFileDiffContentRequest(BaseModel):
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

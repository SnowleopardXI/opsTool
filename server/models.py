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

from typing import Dict, Optional, Union

from pydantic import BaseModel, Field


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


class TunnelCreateRequest(BaseModel):
    site: str
    vm: str
    remote_host: str = "127.0.0.1"
    remote_port: int = Field(ge=1, le=65535)
    local_port: int = Field(default=0, ge=0, le=65535, description="0 picks a free port automatically")
    local_bind: str = "127.0.0.1"


class TunnelInfo(BaseModel):
    id: str
    site: str
    vm: str
    user: str
    host: str
    port: int
    local_bind: str
    local_port: int
    remote_host: str
    remote_port: int
    state: str
    message: str = ""
    active_connections: int = 0
    created_at: str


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

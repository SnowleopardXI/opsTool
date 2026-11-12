/*
 * code is far away from bugs with Hatsune Miku protecting
 * With Miku's leek and song, bugs fade into silence.
 *
 * Miku Guardian in VSCode
 *               39       39
 *              ┏┓       ┏┓
 *             ┏┛┻━━━━━━━┛┻┓
 *         ♪━━━┫   ◕   ◕   ┣━━━♪
 *             ┃     ▽     ┃
 *             ┃  ネギ ミク ┃
 *             ┗━┓       ┏━┛
 *               ┃       ┗━━━━━┓
 *               ┃  Sing Code  ┣━┓
 *               ┃  Kill BUGs  ┏━┛
 *               ┃  Build OK   ┃
 *               ┗┓┓┏━━━━━━━┳┓┏┛
 *                ┃┫┫       ┃┫┫
 *                ┗┻┛       ┗┻┛
 *
 *         ♪ Miku Miku ni shite ageru ♪
 */
import type {
  AccessGroup,
  AccessGroupInput,
  ActionValue,
  Announcement,
  AdUserProfile,
  AuthUser,
  CombinedConfigsResponse,
  ConfigSummary,
  ConsoleStateResponse,
  HealthChecksResponse,
  ManagedUser,
  ScriptsConfig,
  ServiceConfig,
  SftpEntry,
  SiteConfig,
  TagInfo,
  UserActionVariableValues,
  VersionInfo,
  VMConfig,
  OssInstanceInput,
  OssInstanceInfo,
  OssInstances,
  OssObjects,
  OssObjectDetails,
  OssBatchInput,
  OssBatchJob,
} from "./types";

export const getAnnouncements = (unreadOnly = false) =>
  request<Announcement[]>(`/api/announcements?${new URLSearchParams({ unread_only: String(unreadOnly) })}`);
export const publishAnnouncement = (title: string, body: string) =>
  request<Announcement>("/api/announcements", { method: "POST", body: JSON.stringify({ title, body }) });
export const readAnnouncement = (id: number) =>
  request<{ read_at: string }>(`/api/announcements/${id}/read`, { method: "POST" });

export interface SftpTransferProgress {
  loaded: number;
  total?: number;
  percent?: number;
}

export interface RemoteFileContent {
  path: string;
  content: string;
  size: number;
  modified_at?: number;
  is_utf8?: boolean;
  requires_confirmation?: boolean;
  preview_bytes_hex?: string;
  preview_text?: string;
}

export interface RemoteFileSaveResult {
  path: string;
  backup_path?: string;
  size: number;
}

export interface RemoteFileDiffResult {
  left_path: string;
  right_path: string;
  diff: string;
}

export interface DebugConnection {
  owner_user_id?: number | null;
  owner_username?: string;
  owner_display_name?: string;
  id: string;
  kind: string;
  site: string;
  vm: string;
  service?: string | null;
  action?: string | null;
  instance?: string;
  bucket?: string;
  endpoint?: string;
  user: string;
  host: string;
  port: number;
  state: string;
  message: string;
  started_at?: string | null;
  updated_at?: string | null;
}

export interface DebugConnectionsResponse {
  ssh: DebugConnection[];
  sftp: DebugConnection[];
  oss: DebugConnection[];
}

const isViteDevServer = window.location.port === "5173";
const devBackendHost = window.location.hostname === "localhost" ? "localhost" : "127.0.0.1";
const API_BASE = isViteDevServer ? `http://${devBackendHost}:8000` : window.location.origin;
const WS_BASE = isViteDevServer
  ? `ws://${devBackendHost}:8000`
  : `${window.location.protocol === "https:" ? "wss" : "ws"}://${window.location.host}`;
export const AUTH_REQUIRED_EVENT = "maintain-tool:auth-required";
// Responses started before a successful login/logout belong to the previous session
// and must not invalidate the browser's newly established authentication state.
let authenticationGeneration = 0;

// sessionStorage is isolated by origin (including port) and browser tab.
const TOKEN_KEY = "maintain-tool:access-token";
function authenticationHeaders(): Record<string, string> {
  const token = window.sessionStorage.getItem(TOKEN_KEY);
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

function notifyAuthenticationRequired(path: string, status: number, requestGeneration: number) {
  if (
    status === 401 &&
    requestGeneration === authenticationGeneration &&
    path !== "/api/auth/login" &&
    path !== "/api/auth/me"
  ) {
    window.dispatchEvent(new Event(AUTH_REQUIRED_EVENT));
  }
}

async function request<T>(
  path: string,
  options?: RequestInit,
  notifyOnAuthenticationFailure = true,
): Promise<T> {
  const requestGeneration = authenticationGeneration;
  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    credentials: "omit",
    headers: {
      "Content-Type": "application/json",
      ...authenticationHeaders(),
      ...options?.headers,
    },
  });
  if (!response.ok) {
    if (notifyOnAuthenticationFailure) {
      notifyAuthenticationRequired(path, response.status, requestGeneration);
    }
    const payload = await response.json().catch(() => undefined);
    throw new ApiError(payload?.detail ?? response.statusText, response.status);
  }
  return response.json() as Promise<T>;
}

function authenticatedWebSocket(url: string): WebSocket {
  const requestGeneration = authenticationGeneration;
  const token = window.sessionStorage.getItem(TOKEN_KEY);
  const socket = new WebSocket(url, token ? [`maintain-tool.token.${token}`] : []);
  socket.addEventListener("close", (event) => {
    if (event.code === 4401 || event.code === 1006) {
      void getCurrentUser().catch((err) => {
        if (err instanceof ApiError && err.status === 401) {
          notifyAuthenticationRequired("/api/websocket", err.status, requestGeneration);
        }
      });
    }
  });
  return socket;
}

function fallbackFileName(remotePath: string): string {
  return remotePath.split(/[\\/]/).filter(Boolean).pop() || "download";
}

function contentDispositionFileName(header: string | null): string | undefined {
  if (!header) return undefined;

  const utf8Match = header.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8Match?.[1]) {
    return decodeURIComponent(utf8Match[1]);
  }

  const plainMatch = header.match(/filename="?([^";]+)"?/i);
  return plainMatch?.[1];
}

function progressFromBytes(loaded: number, total?: number): SftpTransferProgress {
  return {
    loaded,
    total,
    percent: total && total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : undefined,
  };
}

export function listConfigs(): Promise<ConfigSummary[]> {
  return request<ConfigSummary[]>("/api/configs");
}

export function getCurrentUser(): Promise<AuthUser> {
  return request<AuthUser>("/api/auth/me");
}

export async function login(dc: string, name: string, pwd: string): Promise<AuthUser> {
  const { access_token, token_type: _tokenType, ...user } = await request<AuthUser & { access_token: string; token_type: string }>("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ dc, name, pwd }),
  });
  window.sessionStorage.setItem(TOKEN_KEY, access_token);
  authenticationGeneration += 1;
  return user;
}

export async function logout(): Promise<{ status: string }> {
  const result = await request<{ status: string }>("/api/auth/logout", {
    method: "POST",
  });
  window.sessionStorage.removeItem(TOKEN_KEY);
  authenticationGeneration += 1;
  return result;
}

export function getVersion(): Promise<VersionInfo> {
  return request<VersionInfo>("/api/version");
}

export function getDebugConnections(): Promise<DebugConnectionsResponse> {
  return request<DebugConnectionsResponse>("/api/debug/connections");
}

export function listUsers(): Promise<ManagedUser[]> {
  return request<ManagedUser[]>("/api/users");
}

export function listGroups(): Promise<AccessGroup[]> {
  return request<AccessGroup[]>("/api/groups");
}

export function createGroup(group: AccessGroupInput): Promise<AccessGroup> {
  return request<AccessGroup>("/api/groups", {
    method: "POST",
    body: JSON.stringify(group),
  });
}

export function updateGroup(groupId: number, group: AccessGroupInput): Promise<AccessGroup> {
  return request<AccessGroup>(`/api/groups/${groupId}`, {
    method: "PUT",
    body: JSON.stringify(group),
  });
}

export function deleteGroup(groupId: number): Promise<{ status: string }> {
  return request<{ status: string }>(`/api/groups/${groupId}`, {
    method: "DELETE",
  });
}

export function getAdUserProfile(dc: string, name: string): Promise<AdUserProfile> {
  const params = new URLSearchParams({ dc, name });
  return request<AdUserProfile>(`/api/users/ad-profile?${params.toString()}`);
}

export function createUser(dc: string, name: string, isDev: boolean, groupIds: number[]): Promise<ManagedUser> {
  return request<ManagedUser>("/api/users", {
    method: "POST",
    body: JSON.stringify({ dc, name, is_dev: isDev, group_ids: groupIds }),
  });
}

export function updateUser(
  userId: number,
  updates: { is_dev?: boolean; enabled?: boolean; password?: string; group_ids?: number[] },
): Promise<ManagedUser> {
  return request<ManagedUser>(`/api/users/${userId}`, {
    method: "PUT",
    body: JSON.stringify(updates),
  });
}

export function refreshUser(userId: number): Promise<ManagedUser> {
  return request<ManagedUser>(`/api/users/${userId}/refresh`, {
    method: "POST",
  });
}

export function deleteUser(userId: number): Promise<{ status: string }> {
  return request<{ status: string }>(`/api/users/${userId}`, {
    method: "DELETE",
  });
}

export function closeDebugConnection(source: "ssh" | "sftp" | "oss", id: string): Promise<{ closed: boolean }> {
  return request<{ closed: boolean }>(`/api/debug/connections/${source}/${encodeURIComponent(id)}/close`, {
    method: "POST",
  });
}

export function closeAllDebugConnections(): Promise<{ closed_ssh: number; closed_sftp_pool: boolean; closed_oss: number }> {
  return request<{ closed_ssh: number; closed_sftp_pool: boolean; closed_oss: number }>("/api/debug/connections/close-all", {
    method: "POST",
  });
}

export interface SshSessionPolicy {
  idle_timeout_seconds: number;
  prompt_timeout_seconds: number;
}

export function getSshSessionPolicy(): Promise<SshSessionPolicy> {
  return request<SshSessionPolicy>("/api/connections/ssh/session-policy");
}

export function closeCurrentUserSshConnections(): Promise<{ closed_ssh: number }> {
  return request<{ closed_ssh: number }>("/api/connections/ssh/close-all", {
    method: "POST",
    keepalive: true,
  });
}

export function closeCurrentUserSftpConnections(keepalive = false): Promise<{ closed_sftp: number }> {
  return request<{ closed_sftp: number }>("/api/connections/sftp/close-all", {
    method: "POST",
    keepalive,
  });
}

export function getConfig(site: string): Promise<SiteConfig> {
  return request<SiteConfig>(`/api/configs/${encodeURIComponent(site)}`);
}

export function getCombinedConfigs(): Promise<CombinedConfigsResponse> {
  return request<CombinedConfigsResponse>("/api/configs/combined");
}

export function getConsoleState(): Promise<ConsoleStateResponse> {
  return request<ConsoleStateResponse>("/api/configs/console-state");
}

export function getUserActionVariableValues(): Promise<UserActionVariableValues[]> {
  return request<UserActionVariableValues[]>("/api/action-variable-values");
}

export function runHealthChecks(site: string): Promise<HealthChecksResponse> {
  return request<HealthChecksResponse>(`/api/configs/${encodeURIComponent(site)}/health-checks`, {
    method: "POST",
  });
}

export function runVmHealthChecks(site: string, vm: string): Promise<HealthChecksResponse> {
  return request<HealthChecksResponse>(
    `/api/configs/${encodeURIComponent(site)}/vms/${encodeURIComponent(vm)}/health-checks`,
    {
      method: "POST",
    },
  );
}

export function saveConfig(config: SiteConfig): Promise<SiteConfig> {
  return request<SiteConfig>(`/api/configs/${encodeURIComponent(config.site)}`, {
    method: "PUT",
    body: JSON.stringify(config),
  });
}

export function createConfig(config: SiteConfig): Promise<SiteConfig> {
  return request<SiteConfig>("/api/configs", {
    method: "POST",
    body: JSON.stringify(config),
  });
}

export function deleteConfig(site: string): Promise<{ status: string }> {
  return request<{ status: string }>(`/api/configs/${encodeURIComponent(site)}`, {
    method: "DELETE",
  });
}

export function updateSiteTag(site: string, tag: string): Promise<SiteConfig> {
  return request<SiteConfig>(`/api/configs/${encodeURIComponent(site)}/tag`, {
    method: "PUT",
    body: JSON.stringify({ tag }),
  });
}

export function updateSiteTagColor(site: string, color: string): Promise<{ tag: string; color: string }> {
  return request<{ tag: string; color: string }>(`/api/configs/${encodeURIComponent(site)}/tag-color`, {
    method: "PUT",
    body: JSON.stringify({ color }),
  });
}

export function createTag(tag: string, color: string): Promise<TagInfo> {
  return request<TagInfo>("/api/configs/tags", {
    method: "POST",
    body: JSON.stringify({ tag, color }),
  });
}

export function renameTag(tag: string, newTag: string): Promise<TagInfo> {
  return request<TagInfo>("/api/configs/tags/rename", {
    method: "POST",
    body: JSON.stringify({ tag, new_tag: newTag }),
  });
}

export function deleteTag(tag: string): Promise<{ status: string }> {
  return request<{ status: string }>("/api/configs/tags/delete", {
    method: "POST",
    body: JSON.stringify({ tag }),
  });
}

export function updateTagColor(tag: string, color: string): Promise<TagInfo> {
  return request<TagInfo>("/api/configs/tags/color", {
    method: "PUT",
    body: JSON.stringify({ tag, color }),
  });
}

export function renameConfig(site: string, newSite: string): Promise<SiteConfig> {
  return request<SiteConfig>(`/api/configs/${encodeURIComponent(site)}/rename`, {
    method: "POST",
    body: JSON.stringify({ new_site: newSite }),
  });
}

export function createVmConfig(site: string, vm: string, config: VMConfig): Promise<SiteConfig> {
  return request<SiteConfig>(`/api/configs/${encodeURIComponent(site)}/vms/${encodeURIComponent(vm)}`, {
    method: "POST",
    body: JSON.stringify(config),
  });
}

export function updateVmConfig(site: string, vm: string, config: VMConfig): Promise<SiteConfig> {
  return request<SiteConfig>(`/api/configs/${encodeURIComponent(site)}/vms/${encodeURIComponent(vm)}`, {
    method: "PUT",
    body: JSON.stringify(config),
  });
}

export function renameVmConfig(site: string, vm: string, newVm: string, config: VMConfig): Promise<SiteConfig> {
  return request<SiteConfig>(`/api/configs/${encodeURIComponent(site)}/vms/${encodeURIComponent(vm)}/rename`, {
    method: "POST",
    body: JSON.stringify({ new_vm: newVm, config }),
  });
}

export function deleteVmConfig(site: string, vm: string): Promise<SiteConfig> {
  return request<SiteConfig>(`/api/configs/${encodeURIComponent(site)}/vms/${encodeURIComponent(vm)}`, {
    method: "DELETE",
  });
}

export function createServiceConfig(site: string, vm: string, service: string, config: ServiceConfig): Promise<SiteConfig> {
  return request<SiteConfig>(`/api/configs/${encodeURIComponent(site)}/vms/${encodeURIComponent(vm)}/services/${encodeURIComponent(service)}`, {
    method: "POST",
    body: JSON.stringify(config),
  });
}

export function updateServiceConfig(site: string, vm: string, service: string, config: ServiceConfig): Promise<SiteConfig> {
  return request<SiteConfig>(`/api/configs/${encodeURIComponent(site)}/vms/${encodeURIComponent(vm)}/services/${encodeURIComponent(service)}`, {
    method: "PUT",
    body: JSON.stringify(config),
  });
}

export function renameServiceConfig(site: string, vm: string, service: string, newService: string, config: ServiceConfig): Promise<SiteConfig> {
  return request<SiteConfig>(`/api/configs/${encodeURIComponent(site)}/vms/${encodeURIComponent(vm)}/services/${encodeURIComponent(service)}/rename`, {
    method: "POST",
    body: JSON.stringify({ new_service: newService, config }),
  });
}

export function deleteServiceConfig(site: string, vm: string, service: string): Promise<SiteConfig> {
  return request<SiteConfig>(`/api/configs/${encodeURIComponent(site)}/vms/${encodeURIComponent(vm)}/services/${encodeURIComponent(service)}`, {
    method: "DELETE",
  });
}

export function createActionConfig(site: string, vm: string, service: string, action: string, config: ActionValue): Promise<SiteConfig> {
  return request<SiteConfig>(`/api/configs/${encodeURIComponent(site)}/vms/${encodeURIComponent(vm)}/services/${encodeURIComponent(service)}/actions/${encodeURIComponent(action)}`, {
    method: "POST",
    body: JSON.stringify(config),
  });
}

export function updateActionConfig(site: string, vm: string, service: string, action: string, config: ActionValue): Promise<SiteConfig> {
  return request<SiteConfig>(`/api/configs/${encodeURIComponent(site)}/vms/${encodeURIComponent(vm)}/services/${encodeURIComponent(service)}/actions/${encodeURIComponent(action)}`, {
    method: "PUT",
    body: JSON.stringify(config),
  });
}

export function renameActionConfig(site: string, vm: string, service: string, action: string, newAction: string, config: ActionValue): Promise<SiteConfig> {
  return request<SiteConfig>(`/api/configs/${encodeURIComponent(site)}/vms/${encodeURIComponent(vm)}/services/${encodeURIComponent(service)}/actions/${encodeURIComponent(action)}/rename`, {
    method: "POST",
    body: JSON.stringify({ new_action: newAction, config }),
  });
}

export function deleteActionConfig(site: string, vm: string, service: string, action: string): Promise<SiteConfig> {
  return request<SiteConfig>(`/api/configs/${encodeURIComponent(site)}/vms/${encodeURIComponent(vm)}/services/${encodeURIComponent(service)}/actions/${encodeURIComponent(action)}`, {
    method: "DELETE",
  });
}

export function getScripts(): Promise<ScriptsConfig> {
  return request<ScriptsConfig>("/api/scripts");
}

export function saveScripts(config: ScriptsConfig): Promise<ScriptsConfig> {
  return request<ScriptsConfig>("/api/scripts", {
    method: "PUT",
    body: JSON.stringify(config),
  });
}

export function listSftp(site: string, vm: string, path: string, service?: string): Promise<SftpEntry[]> {
  return request<SftpEntry[]>("/api/sftp/list", {
    method: "POST",
    body: JSON.stringify({ site, vm, path, service }),
  });
}

export function disconnectSftp(site: string, vm: string, keepalive = false): Promise<{ closed: boolean }> {
  return request<{ closed: boolean }>("/api/sftp/disconnect", {
    method: "POST",
    body: JSON.stringify({ site, vm }),
    keepalive,
  }, false);
}

export async function downloadSftp(
  site: string,
  vm: string,
  remotePath: string,
  localName?: string,
  onProgress?: (progress: SftpTransferProgress) => void,
  signal?: AbortSignal,
  service?: string,
): Promise<{ filename: string; size: number }> {
  const requestGeneration = authenticationGeneration;
  const response = await fetch(`${API_BASE}/api/sftp/download`, {
    credentials: "omit",
    headers: {
      "Content-Type": "application/json",
      ...authenticationHeaders(),
    },
    method: "POST",
    body: JSON.stringify({ site, vm, remote_path: remotePath, local_name: localName, service }),
    signal,
  });

  if (!response.ok) {
    notifyAuthenticationRequired("/api/sftp/download", response.status, requestGeneration);
    const payload = await response.json().catch(() => undefined);
    throw new ApiError(payload?.detail ?? response.statusText, response.status);
  }

  const total = Number(response.headers.get("Content-Length")) || undefined;
  const chunks: BlobPart[] = [];
  let loaded = 0;

  if (response.body) {
    const reader = response.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer);
        loaded += value.byteLength;
        onProgress?.(progressFromBytes(loaded, total));
      }
    }
  } else {
    const fallbackBlob = await response.blob();
    loaded = fallbackBlob.size;
    chunks.push(await fallbackBlob.arrayBuffer());
    onProgress?.(progressFromBytes(loaded, total));
  }

  const blob = new Blob(chunks, { type: response.headers.get("Content-Type") ?? "application/octet-stream" });
  onProgress?.(progressFromBytes(blob.size, total ?? blob.size));
  const filename = contentDispositionFileName(response.headers.get("Content-Disposition")) ?? localName ?? fallbackFileName(remotePath);
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);

  return { filename, size: blob.size };
}

export function uploadSftp(
  site: string,
  vm: string,
  remoteDir: string,
  file: File,
  onProgress?: (progress: SftpTransferProgress) => void,
  service?: string,
): Promise<{ remote_path: string; size: number }> {
  const params = new URLSearchParams({
    site,
    vm,
    remote_dir: remoteDir,
    filename: file.name,
  });
  if (service !== undefined) params.set("service", service);

  return new Promise((resolve, reject) => {
    const requestGeneration = authenticationGeneration;
    const request = new XMLHttpRequest();
    request.open("POST", `${API_BASE}/api/sftp/upload?${params.toString()}`);
    request.withCredentials = false;
    for (const [name, value] of Object.entries(authenticationHeaders())) {
      request.setRequestHeader(name, value);
    }
    request.setRequestHeader("Content-Type", file.type || "application/octet-stream");

    request.upload.onprogress = (event) => {
      onProgress?.(progressFromBytes(event.loaded, event.lengthComputable ? event.total : file.size));
    };

    request.onload = () => {
      if (request.status < 200 || request.status >= 300) {
        notifyAuthenticationRequired("/api/sftp/upload", request.status, requestGeneration);
        try {
          const payload = JSON.parse(request.responseText);
          reject(new ApiError(payload?.detail ?? request.statusText, request.status));
        } catch {
          reject(new ApiError(request.statusText, request.status));
        }
        return;
      }

      onProgress?.(progressFromBytes(file.size, file.size));
      resolve(JSON.parse(request.responseText));
    };

    request.onerror = () => reject(new Error("SFTP upload failed"));
    request.onabort = () => reject(new Error("SFTP upload was cancelled"));
    request.send(file);
  });
}

export function renameSftp(site: string, vm: string, remotePath: string, newName: string, service?: string): Promise<{ remote_path: string }> {
  return request<{ remote_path: string }>("/api/sftp/rename", {
    method: "POST",
    body: JSON.stringify({ site, vm, remote_path: remotePath, new_name: newName, service }),
  });
}

export function deleteSftp(site: string, vm: string, remotePath: string, service?: string): Promise<{ remote_path: string }> {
  return request<{ remote_path: string }>("/api/sftp/delete", {
    method: "POST",
    body: JSON.stringify({ site, vm, remote_path: remotePath, service }),
  });
}

export function createSftpEntry(
  site: string,
  vm: string,
  parentDir: string,
  name: string,
  kind: "file" | "directory",
  service?: string,
): Promise<{ remote_path: string; is_dir: boolean }> {
  return request<{ remote_path: string; is_dir: boolean }>("/api/sftp/create", {
    method: "POST",
    body: JSON.stringify({ site, vm, parent_dir: parentDir, name, kind, service }),
  });
}

export function openRemoteFile(site: string, vm: string, remotePath: string, forceText = false, service?: string): Promise<RemoteFileContent> {
  return request<RemoteFileContent>("/api/remote-file/read", {
    method: "POST",
    body: JSON.stringify({ site, vm, remote_path: remotePath, force_text: forceText, service }),
  });
}

export function saveRemoteFile(
  site: string,
  vm: string,
  remotePath: string,
  content: string,
  useSudo = false,
  service?: string,
): Promise<RemoteFileSaveResult> {
  return request<RemoteFileSaveResult>("/api/remote-file/save", {
    method: "POST",
    body: JSON.stringify({ site, vm, remote_path: remotePath, content, use_sudo: useSudo, service }),
  });
}

export function diffRemoteFiles(site: string, vm: string, leftPath: string, rightPath: string, service?: string): Promise<RemoteFileDiffResult> {
  return request<RemoteFileDiffResult>("/api/remote-file/diff", {
    method: "POST",
    body: JSON.stringify({ site, vm, left_path: leftPath, right_path: rightPath, service }),
  });
}

export function diffRemoteFileWithContent(
  site: string,
  vm: string,
  leftPath: string,
  rightLabel: string,
  content: string,
  service?: string,
): Promise<RemoteFileDiffResult> {
  return request<RemoteFileDiffResult>("/api/remote-file/diff-content", {
    method: "POST",
    body: JSON.stringify({ site, vm, left_path: leftPath, right_label: rightLabel, content, service }),
  });
}

export function executionSocket(
  site: string,
  vm: string,
  service: string,
  action: string,
  variables: Record<string, string> = {},
): WebSocket {
  const parts = [site, vm, service, action].map(encodeURIComponent).join("/");
  const params = new URLSearchParams();
  if (Object.keys(variables).length > 0) {
    params.set("variables", JSON.stringify(variables));
  }
  const query = params.toString();
  return authenticatedWebSocket(`${WS_BASE}/ws/execute/${parts}${query ? `?${query}` : ""}`);
}

export function serviceShellSocket(site: string, vm: string, service: string): WebSocket {
  const parts = [site, vm, service].map(encodeURIComponent).join("/");
  return authenticatedWebSocket(`${WS_BASE}/ws/shell/${parts}`);
}

export function vmShellSocket(site: string, vm: string): WebSocket {
  const parts = [site, vm].map(encodeURIComponent).join("/");
  return authenticatedWebSocket(`${WS_BASE}/ws/shell/${parts}`);
}

export interface GlobalKey { alias: string; format: "openssh" | "putty" }
export interface GlobalKeyUsage {
  site: string;
  vm: string;
  field: "key_ref" | "putty_key_ref";
}
export interface GlobalKeyDetails {
  alias: string;
  usages: GlobalKeyUsage[];
}
export const getGlobalKeys = () => request<GlobalKey[]>("/api/keys");
export const getGlobalKeyDetails = (alias: string) =>
  request<GlobalKeyDetails>(`/api/keys/${encodeURIComponent(alias)}/references`);
export const uploadGlobalKey = (alias: string, content: string, passphrase: string) =>
  request<GlobalKey>("/api/keys", { method: "POST", body: JSON.stringify({ alias, content, passphrase }) });
export const renameGlobalKey = (alias: string, newAlias: string) =>
  request<GlobalKey>(`/api/keys/${encodeURIComponent(alias)}`, {
    method: "PATCH",
    body: JSON.stringify({ alias: newAlias }),
  });
export const deleteGlobalKey = (alias: string) =>
  request<{ status: string }>(`/api/keys/${encodeURIComponent(alias)}`, { method: "DELETE" });

export function updateSiteLinks(site: string, link_groups: import("./types").SiteLinkGroup[]): Promise<{ link_groups: import("./types").SiteLinkGroup[] }> {
  return request(`/api/configs/${encodeURIComponent(site)}/links`, { method: "PUT", body: JSON.stringify({ link_groups }) });
}

function ossPath(site: string, instance?: string) {
  return `/api/oss/${encodeURIComponent(site)}${instance === undefined ? "" : `/${encodeURIComponent(instance)}`}`;
}

export const getOssInstances = (site: string) => request<OssInstances>(`${ossPath(site)}/instances`);
export const saveOssInstance = (site: string, instance: string, input: OssInstanceInput) =>
  request<OssInstanceInfo>(`/api/configs/${encodeURIComponent(site)}/oss/${encodeURIComponent(instance)}`, {
    method: "PUT", body: JSON.stringify(input),
  });
export const deleteOssInstance = (site: string, instance: string) =>
  request(`/api/configs/${encodeURIComponent(site)}/oss/${encodeURIComponent(instance)}`, { method: "DELETE" });
export const getOssBuckets = (site: string, instance: string) =>
  request<{ buckets: string[] }>(`${ossPath(site, instance)}/buckets`);
export const createOssBucket = (site: string, instance: string, bucket: string) =>
  request(`${ossPath(site, instance)}/buckets`, { method: "POST", body: JSON.stringify({ bucket }) });
export const deleteOssBucket = (site: string, instance: string, bucket: string) =>
  request(`${ossPath(site, instance)}/buckets?${new URLSearchParams({ bucket })}`, { method: "DELETE" });
export const getOssObjects = (site: string, instance: string, bucket: string, prefix: string, continuation = "", pageSize = 10) =>
  request<OssObjects>(`${ossPath(site, instance)}/objects?${new URLSearchParams({ bucket, prefix, continuation, page_size: String(pageSize) })}`);
export const getOssObjectDetails = (site: string, instance: string, bucket: string, key: string) =>
  request<OssObjectDetails>(`${ossPath(site, instance)}/objects/metadata?${new URLSearchParams({ bucket, key })}`);
export const deleteOssObject = (site: string, instance: string, bucket: string, key: string) =>
  request(`${ossPath(site, instance)}/objects?${new URLSearchParams({ bucket, key })}`, { method: "DELETE" });
export const uploadOssObject = (site: string, instance: string, bucket: string, key: string, file: File) =>
  request(`${ossPath(site, instance)}/objects?${new URLSearchParams({ bucket, key })}`, {
    method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: file,
  });
export const disconnectOss = (site: string, instance: string, keepalive = false) =>
  request<{ closed: number }>("/api/oss/disconnect", {
    method: "POST", body: JSON.stringify({ site, instance }), keepalive,
  }, false);

export const startOssBatch = (site: string, instance: string, input: OssBatchInput) =>
  request<OssBatchJob>(`${ossPath(site, instance)}/batch/${input.action}`, {
    method: "POST", body: JSON.stringify(input),
  });
export const getCurrentOssJob = (site: string, instance: string) =>
  request<{ job: OssBatchJob | null }>(`${ossPath(site, instance)}/jobs`);
export const getOssJob = (site: string, instance: string, id: string) =>
  request<OssBatchJob>(`${ossPath(site, instance)}/jobs/${encodeURIComponent(id)}`);
export const stopOssJob = (site: string, instance: string, id: string) =>
  request<OssBatchJob>(`${ossPath(site, instance)}/jobs/${encodeURIComponent(id)}/stop`, { method: "POST" });
export const downloadOssJob = (site: string, instance: string, id: string) =>
  downloadOssFile(`${ossPath(site, instance)}/jobs/${encodeURIComponent(id)}/download`, "batch-download.zip");

export const downloadOssObject = (site: string, instance: string, bucket: string, key: string) =>
  downloadOssFile(`${ossPath(site, instance)}/download?${new URLSearchParams({ bucket, key })}`, key);

async function downloadOssFile(path: string, key: string) {
  const generation = authenticationGeneration;
  const response = await fetch(`${API_BASE}${path}`, { credentials: "omit", headers: authenticationHeaders() });
  if (!response.ok) {
    notifyAuthenticationRequired(path, response.status, generation);
    const payload = await response.json().catch(() => undefined);
    throw new ApiError(payload?.detail ?? response.statusText, response.status);
  }
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = contentDispositionFileName(response.headers.get("Content-Disposition")) ?? fallbackFileName(key);
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

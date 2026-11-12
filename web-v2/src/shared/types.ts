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
export interface AuthUser {
  id: number;
  dc: string;
  name: string;
  display_name: string;
  is_dev: boolean;
  is_local_admin: boolean;
  all_sites: boolean;
  remote_access_all_sites: boolean;
  read_only?: boolean;
  file_access_all_sites?: boolean;
  file_access_sites?: string[];
  oss_access_all_sites?: boolean;
  oss_access_sites?: string[];
  oss_read_only_all_sites?: boolean;
  oss_read_only_sites?: string[];
  sites: string[];
  remote_access_sites: string[];
  navigation_all_sites?: boolean;
  navigation_sites?: string[];
}

export interface Announcement {
  id: number;
  title: string;
  body: string;
  author_name: string;
  created_at: string;
  read_at: string | null;
}

export interface AdUserProfile {
  sAMAccountName: string;
  displayName: string;
  department: string;
  company: string;
  mail: string;
  mailNickname: string;
  dc: string;
}

export interface ManagedUser {
  id: number;
  dc: string;
  name: string;
  display_name: string;
  department: string;
  company: string;
  mail: string;
  mail_nickname: string;
  is_dev: boolean;
  is_local_admin: boolean;
  enabled: boolean;
  provisioned: boolean;
  group_ids: number[];
  created_at: string;
  updated_at: string;
  last_login_at?: string | null;
}

export interface AccessGroup {
  id: number;
  name: string;
  all_sites: boolean;
  sites: string[];
  allow_remote_access: boolean;
  allow_file_access: boolean;
  allow_oss_access?: boolean;
  oss_read_only?: boolean;
  read_only: boolean;
  navigation_only?: boolean;
  user_count: number;
  created_at: string;
  updated_at: string;
}

export interface AccessGroupInput {
  name: string;
  all_sites: boolean;
  sites: string[];
  allow_remote_access: boolean;
  allow_file_access: boolean;
  allow_oss_access?: boolean;
  oss_read_only?: boolean;
  read_only: boolean;
  navigation_only?: boolean;
}

export interface ActionConfig {
  script: string;
  script_id?: string;
  variables: Record<string, string>;
}

export type ActionValue = string | ActionConfig;

export interface UserActionVariableValues {
  site: string;
  vm: string;
  service: string;
  action: string;
  variables: Record<string, string>;
}

export interface SharedScript {
  id: string;
  name: string;
  body: string;
}

export interface ScriptsConfig {
  scripts: SharedScript[];
}

export interface CombinedConfigsResponse {
  configs: Record<string, SiteConfig>;
  scripts: ScriptsConfig;
  tag_colors: Record<string, string>;
  tags: TagInfo[];
}

export interface TagInfo {
  name: string;
  color: string;
  site_count: number;
}

export interface ConsoleStateResponse {
  combined: CombinedConfigsResponse;
  action_variable_values: UserActionVariableValues[];
}

export interface HealthCheckConfig {
  script: string;
  script_id?: string;
  variables: Record<string, string>;
  timeout_seconds: number;
}

export interface ServiceConfig {
  location: string;
  use_sudo?: boolean;
  health_check?: HealthCheckConfig | null;
  actions: Record<string, ActionValue>;
}

export interface VMConfig {
  ip: string;
  user: string;
  port: number;
  password?: string;
  key?: string;
  putty_key?: string;
  key_ref?: string;
  putty_key_ref?: string;
  jump_site?: string | null;
  jump_vm?: string | null;
  health_check?: HealthCheckConfig | null;
  services: Record<string, ServiceConfig>;
}

export interface SiteLinkGroup {
  name: string;
  links: { name: string; url: string }[];
}

export interface OssInstanceInfo {
  endpoint: string;
  bucket: string;
  region: string;
  path_style: boolean;
  verify_ssl: boolean;
}

export interface OssInstanceInput extends OssInstanceInfo {
  access_key: string;
  secret_key: string;
}

export interface OssInstances {
  instances: Record<string, OssInstanceInfo>;
  read_only: boolean;
  can_manage_instances: boolean;
}

export interface OssObjects {
  prefixes: string[];
  objects: { key: string; size: number; modified_at: string }[];
  continuation: string;
}

export interface OssBatchInput {
  action: "query" | "download" | "delete";
  bucket: string;
  keys: string[];
  prefix: string;
  latest_json: boolean;
  selection: boolean;
}

export interface OssBatchJob {
  id: string;
  action: OssBatchInput["action"];
  bucket: string;
  prefix: string;
  state: "running" | "completed" | "cancelled" | "failed";
  current: number;
  total: number;
  message: string;
  success: number;
  failed: number;
  objects: number;
  bytes: number;
  error: string;
  download: boolean;
  results: {
    input: string;
    key: string;
    status: "success" | "failed" | "cancelled";
    exists?: boolean | null;
    kind?: "file" | "folder" | null;
    message: string;
    objects: number;
    bytes: number;
  }[];
}

export interface OssObjectDetails {
  bucket: string;
  key: string;
  size: number;
  modified_at: string | null;
  etag: string;
  content_type: string;
  content_disposition: string;
  content_encoding: string;
  cache_control: string;
  expires: string | null;
  storage_class: string;
  version_id: string;
  server_side_encryption: string;
  metadata: Record<string, string>;
}

export interface SiteConfig {
  link_groups?: SiteLinkGroup[];
  site: string;
  tag: string;
  vms: Record<string, VMConfig>;
}

export interface ConfigSummary {
  site: string;
  tag: string;
  vm_count: number;
  service_count: number;
  action_count: number;
}

export interface VersionInfo {
  version: string;
  frontend_hash: string;
  backend_hash: string;
  build_time: string;
}

export interface Selection {
  site?: string;
  vm?: string;
  service?: string;
  action?: string;
}

export interface SftpEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  modified_at?: number;
  is_symlink?: boolean;
  symlink_target?: string;
}

export type ServiceHealthStatus = "healthy" | "unknown" | "unhealthy" | "checking";

export interface ServiceHealthResult {
  site: string;
  vm: string;
  service: string;
  status: Exclude<ServiceHealthStatus, "checking">;
  checked_at: string;
  exit_code?: number;
  duration_seconds?: number;
  output: string;
  error: string;
}

export interface VMHealthResult {
  site: string;
  vm: string;
  status: Exclude<ServiceHealthStatus, "checking">;
  checked_at: string;
  exit_code?: number;
  duration_seconds?: number;
  output: string;
  error: string;
}

export interface HealthChecksResponse {
  vms: VMHealthResult[];
  services: ServiceHealthResult[];
}

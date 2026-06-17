export interface ActionConfig {
  script: string;
  variables: Record<string, string>;
}

export type ActionValue = string | ActionConfig;

export interface ServiceConfig {
  location: string;
  use_sudo?: boolean;
  actions: Record<string, ActionValue>;
}

export interface VMConfig {
  ip: string;
  user: string;
  port: number;
  password?: string;
  key?: string;
  services: Record<string, ServiceConfig>;
}

export interface SiteConfig {
  site: string;
  vms: Record<string, VMConfig>;
}

export interface ConfigSummary {
  site: string;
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

export interface ModeInfo {
  dev: boolean;
  mode: "dev" | "standard";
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

import type { ConfigSummary, SftpEntry, SiteConfig } from "./types";

const isViteDevServer = window.location.port === "5173";
const API_BASE = isViteDevServer ? "http://127.0.0.1:8000" : window.location.origin;
const WS_BASE = isViteDevServer
  ? "ws://127.0.0.1:8000"
  : `${window.location.protocol === "https:" ? "wss" : "ws"}://${window.location.host}`;

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    headers: {
      "Content-Type": "application/json",
      ...options?.headers,
    },
    ...options,
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => undefined);
    throw new Error(payload?.detail ?? response.statusText);
  }
  return response.json() as Promise<T>;
}

export function listConfigs(): Promise<ConfigSummary[]> {
  return request<ConfigSummary[]>("/api/configs");
}

export function getConfig(site: string): Promise<SiteConfig> {
  return request<SiteConfig>(`/api/configs/${encodeURIComponent(site)}`);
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

export function listSftp(site: string, vm: string, path: string): Promise<SftpEntry[]> {
  return request<SftpEntry[]>("/api/sftp/list", {
    method: "POST",
    body: JSON.stringify({ site, vm, path }),
  });
}

export function downloadSftp(
  site: string,
  vm: string,
  remotePath: string,
  localName?: string,
): Promise<{ local_path: string; size: number }> {
  return request<{ local_path: string; size: number }>("/api/sftp/download", {
    method: "POST",
    body: JSON.stringify({ site, vm, remote_path: remotePath, local_name: localName }),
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
  return new WebSocket(`${WS_BASE}/ws/execute/${parts}${query ? `?${query}` : ""}`);
}

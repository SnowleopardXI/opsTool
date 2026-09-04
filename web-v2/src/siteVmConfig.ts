import type { SiteConfig, VMConfig } from "../../web/src/types";

export interface VmEditorDraft {
  name: string;
  ip: string;
  user: string;
  port: string;
  password: string;
  key: string;
  puttyKey: string;
  healthCheckEnabled: boolean;
  healthCheckScript: string;
  healthCheckTimeout: string;
}

export function createVmEditorDraft(name = "", vm?: VMConfig): VmEditorDraft {
  return {
    name,
    ip: vm?.ip ?? "",
    user: vm?.user ?? "",
    port: String(vm?.port ?? 22),
    password: vm?.password ?? "",
    key: vm?.key ?? "",
    puttyKey: vm?.putty_key ?? "",
    healthCheckEnabled: Boolean(vm?.health_check),
    healthCheckScript: vm?.health_check?.script ?? "",
    healthCheckTimeout: String(vm?.health_check?.timeout_seconds ?? 10),
  };
}

export function saveVmDraft(
  config: SiteConfig,
  originalName: string | null,
  draft: VmEditorDraft,
): SiteConfig {
  const name = draft.name.trim();
  const ip = draft.ip.trim();
  const user = draft.user.trim();
  const port = Number(draft.port);
  const healthCheckTimeout = Number(draft.healthCheckTimeout);

  if (!name) throw new Error("VM 名称不能为空。");
  if (name.includes("/") || name === "." || name === "..") {
    throw new Error("VM 名称不能包含 /，也不能是 . 或 ..。");
  }
  if (!ip) throw new Error("IP 或主机名不能为空。");
  if (!user) throw new Error("SSH 用户不能为空。");
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("SSH 端口必须是 1 到 65535 之间的整数。");
  }
  if (!draft.password && !draft.key.trim()) {
    throw new Error("必须配置 SSH 密码或 OpenSSH 私钥。");
  }
  if (draft.healthCheckEnabled && !draft.healthCheckScript.trim()) {
    throw new Error("启用 VM 健康检查时必须填写检查脚本。");
  }
  if (
    draft.healthCheckEnabled
    && (!Number.isInteger(healthCheckTimeout) || healthCheckTimeout < 1 || healthCheckTimeout > 300)
  ) {
    throw new Error("健康检查超时必须是 1 到 300 之间的整数。");
  }
  if (originalName === null && config.vms[name]) {
    throw new Error(`VM ${name} 已存在。`);
  }
  if (originalName !== null && !config.vms[originalName]) {
    throw new Error(`VM ${originalName} 不存在。`);
  }
  if (originalName !== null && name !== originalName) {
    throw new Error("VM 名称不能在连接编辑器中修改。");
  }

  const existing = originalName === null ? undefined : config.vms[originalName];
  const vm: VMConfig = {
    ...existing,
    ip,
    user,
    port,
    password: draft.password || undefined,
    key: draft.key || undefined,
    putty_key: draft.puttyKey || undefined,
    health_check: draft.healthCheckEnabled ? {
      script: draft.healthCheckScript,
      variables: existing?.health_check?.variables ?? {},
      timeout_seconds: healthCheckTimeout,
    } : null,
    services: existing?.services ?? {},
  };

  return {
    ...config,
    vms: {
      ...config.vms,
      [name]: vm,
    },
  };
}

import type { SiteConfig, VMConfig } from "../../web/src/types";

export interface VmEditorDraft {
  name: string;
  ip: string;
  user: string;
  port: string;
  password: string;
  key: string;
  puttyKey: string;
  jumpVm: string;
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
    jumpVm: vm?.jump_vm ?? "",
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
  if (draft.jumpVm && draft.jumpVm === name) {
    throw new Error("VM 不能将自身设置为 SSH 跳板。");
  }
  if (draft.jumpVm && !config.vms[draft.jumpVm]) {
    throw new Error(`SSH 跳板 VM ${draft.jumpVm} 不存在于当前站点。`);
  }
  if (draft.jumpVm && config.vms[draft.jumpVm]?.jump_vm) {
    throw new Error("仅支持一层 SSH 跳板，所选跳板 VM 必须可被后端直接连接。");
  }
  if (
    draft.jumpVm
    && originalName !== null
    && Object.entries(config.vms).some(([vmName, vm]) => vmName !== originalName && vm.jump_vm === originalName)
  ) {
    throw new Error("当前 VM 已被其他 VM 用作跳板，不能再为它配置上级跳板。");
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
  if (config.vms[name] && name !== originalName) {
    throw new Error(`VM ${name} 已存在。`);
  }
  if (originalName !== null && !config.vms[originalName]) {
    throw new Error(`VM ${originalName} 不存在。`);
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
    jump_vm: draft.jumpVm || undefined,
    health_check: draft.healthCheckEnabled ? {
      script: draft.healthCheckScript,
      variables: existing?.health_check?.variables ?? {},
      timeout_seconds: healthCheckTimeout,
    } : null,
    services: existing?.services ?? {},
  };

  const vms = { ...config.vms };
  if (originalName !== null && originalName !== name) delete vms[originalName];
  vms[name] = vm;
  return { ...config, vms };
}

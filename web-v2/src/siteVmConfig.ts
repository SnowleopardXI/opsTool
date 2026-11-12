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
import type { SiteConfig, VMConfig } from "./shared/types";

export interface VmEditorDraft {
  name: string;
  ip: string;
  user: string;
  port: string;
  password: string;
  key: string;
  puttyKey: string;
  jumpSite: string;
  jumpVm: string;
  healthCheckEnabled: boolean;
  healthCheckScript: string;
  healthCheckScriptId: string;
  healthCheckVariables: Record<string, string>;
  healthCheckTimeout: string;
}

export function createVmEditorDraft(name = "", vm?: VMConfig, currentSite = ""): VmEditorDraft {
  return {
    name,
    ip: vm?.ip ?? "",
    user: vm?.user ?? "",
    port: String(vm?.port ?? 22),
    password: vm?.password ?? "",
    key: vm?.key_ref ?? "",
    puttyKey: vm?.putty_key_ref ?? "",
    jumpSite: vm?.jump_site ?? (vm?.jump_vm ? currentSite : ""),
    jumpVm: vm?.jump_vm ?? "",
    healthCheckEnabled: Boolean(vm?.health_check),
    healthCheckScript: vm?.health_check?.script ?? "",
    healthCheckScriptId: vm?.health_check?.script_id ?? "",
    healthCheckVariables: { ...(vm?.health_check?.variables ?? {}) },
    healthCheckTimeout: String(vm?.health_check?.timeout_seconds ?? 10),
  };
}

export function saveVmDraft(
  config: SiteConfig,
  originalName: string | null,
  draft: VmEditorDraft,
  configs: Record<string, SiteConfig> = { [config.site]: config },
): SiteConfig {
  const name = draft.name.trim();
  const ip = draft.ip.trim();
  const user = draft.user.trim();
  const port = Number(draft.port);
  const healthCheckTimeout = Number(draft.healthCheckTimeout);
  const existing = originalName === null ? undefined : config.vms[originalName];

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
  const jumpSite = draft.jumpVm ? (draft.jumpSite.trim() || config.site) : "";
  const jumpConfig = jumpSite ? configs[jumpSite] : undefined;
  const jumpVm = jumpConfig?.vms[draft.jumpVm];
  if (draft.jumpVm && jumpSite === config.site && draft.jumpVm === name) {
    throw new Error("VM 不能将自身设置为 SSH 跳板。");
  }
  if (draft.jumpVm && jumpConfig && !jumpVm) {
    throw new Error(`SSH 跳板 VM ${jumpSite} / ${draft.jumpVm} 不存在。`);
  }
  if (
    draft.jumpVm
    && !jumpConfig
    && (
      draft.jumpVm !== existing?.jump_vm
      || jumpSite !== (existing?.jump_site || config.site)
    )
  ) {
    throw new Error(`无权访问 SSH 跳板站点 ${jumpSite}，不能修改该跳板配置。`);
  }
  if (jumpVm?.jump_vm) {
    throw new Error("仅支持一层 SSH 跳板，所选跳板 VM 必须可被后端直接连接。");
  }
  if (
    draft.jumpVm
    && originalName !== null
    && Object.entries(configs).some(([ownerSite, ownerConfig]) =>
      Object.entries(ownerConfig.vms).some(([vmName, vm]) =>
        !(ownerSite === config.site && vmName === originalName)
        && vm.jump_vm === originalName
        && (vm.jump_site || ownerSite) === config.site,
      ),
    )
  ) {
    throw new Error("当前 VM 已被其他 VM 用作跳板，不能再为它配置上级跳板。");
  }
  if (draft.healthCheckEnabled && !draft.healthCheckScript.trim() && !draft.healthCheckScriptId.trim()) {
    throw new Error("启用 VM 健康检查时必须填写检查脚本或选择共享脚本。");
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
  const vm: VMConfig = {
    ...existing,
    ip,
    user,
    port,
    password: draft.password || undefined,
    key: undefined,
    key_ref: draft.key || undefined,
    putty_key: undefined,
    putty_key_ref: draft.puttyKey || undefined,
    jump_site: draft.jumpVm && jumpSite !== config.site ? jumpSite : undefined,
    jump_vm: draft.jumpVm || undefined,
    health_check: draft.healthCheckEnabled ? {
      script: draft.healthCheckScript,
      script_id: draft.healthCheckScriptId.trim() || undefined,
      variables: { ...draft.healthCheckVariables },
      timeout_seconds: healthCheckTimeout,
    } : null,
    services: existing?.services ?? {},
  };

  const vms = { ...config.vms };
  if (originalName !== null && originalName !== name) delete vms[originalName];
  vms[name] = vm;
  return { ...config, vms };
}

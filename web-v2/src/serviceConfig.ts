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
import type { ServiceConfig } from "./shared/types";

export interface ServiceEditorDraft {
  name: string;
  location: string;
  useSudo: boolean;
  healthCheckEnabled: boolean;
  healthCheckScript: string;
  healthCheckScriptId: string;
  healthCheckVariables: Record<string, string>;
  healthCheckTimeout: string;
}

export function createServiceEditorDraft(name = "", service?: ServiceConfig): ServiceEditorDraft {
  return {
    name,
    location: service?.location ?? ".",
    useSudo: Boolean(service?.use_sudo),
    healthCheckEnabled: Boolean(service?.health_check),
    healthCheckScript: service?.health_check?.script ?? "",
    healthCheckScriptId: service?.health_check?.script_id ?? "",
    healthCheckVariables: { ...(service?.health_check?.variables ?? {}) },
    healthCheckTimeout: String(service?.health_check?.timeout_seconds ?? 10),
  };
}

export function saveServiceDraft(
  existing: ServiceConfig | undefined,
  draft: ServiceEditorDraft,
): { name: string; config: ServiceConfig } {
  const name = draft.name.trim();
  const location = draft.location.trim();
  const timeout = Number(draft.healthCheckTimeout);

  if (!name) throw new Error("服务名称不能为空。");
  if (name.includes("/") || name === "." || name === "..") {
    throw new Error("服务名称不能包含 /，也不能是 . 或 ..。");
  }
  if (!location) throw new Error("工作目录不能为空。");
  if (draft.healthCheckEnabled && !draft.healthCheckScript.trim() && !draft.healthCheckScriptId.trim()) {
    throw new Error("启用服务健康检查时必须填写检查脚本或选择共享脚本。");
  }
  if (
    draft.healthCheckEnabled
    && (!Number.isInteger(timeout) || timeout < 1 || timeout > 300)
  ) {
    throw new Error("健康检查超时必须是 1 到 300 之间的整数。");
  }

  return {
    name,
    config: {
      location,
      use_sudo: draft.useSudo,
      health_check: draft.healthCheckEnabled ? {
        script: draft.healthCheckScript,
        script_id: draft.healthCheckScriptId.trim() || undefined,
        variables: { ...draft.healthCheckVariables },
        timeout_seconds: timeout,
      } : null,
      actions: existing?.actions ?? {},
    },
  };
}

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
import type { ActionConfig, ActionValue } from "./types";

export function isActionConfig(action: ActionValue | undefined): action is ActionConfig {
  return typeof action === "object" && action !== null;
}

export function isSharedAction(action: ActionValue | undefined): boolean {
  return isActionConfig(action) && typeof action.script_id === "string" && action.script_id.trim().length > 0;
}

export function getActionScript(action: ActionValue | undefined): string {
  return typeof action === "string" ? action : action?.script ?? "";
}

export function getActionScriptId(action: ActionValue | undefined): string {
  return isActionConfig(action) ? action.script_id?.trim() ?? "" : "";
}

export function getActionVariables(action: ActionValue | undefined): Record<string, string> {
  return isActionConfig(action) ? { ...action.variables } : {};
}

export function actionVariableValuesKey(site: string, vm: string, service: string, action: string): string {
  return JSON.stringify([site, vm, service, action]);
}

export function resolveActionVariableValues(
  action: ActionValue | undefined,
  userValues: Record<string, string> = {},
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(getActionVariables(action)).map(([name, defaultValue]) => [
      name,
      Object.prototype.hasOwnProperty.call(userValues, name) ? userValues[name] : defaultValue,
    ]),
  );
}

export function withActionScript(action: ActionValue | undefined, script: string): ActionValue {
  const variables = getActionVariables(action);
  if (Object.keys(variables).length === 0 && typeof action === "string") {
    return script;
  }
  return { script, script_id: undefined, variables };
}

export function withActionScriptId(action: ActionValue | undefined, scriptId: string): ActionConfig {
  const variables = getActionVariables(action);
  return {
    script: typeof action === "string" ? action : action?.script ?? "",
    script_id: scriptId || undefined,
    variables,
  };
}

export function withActionVariables(
  action: ActionValue | undefined,
  variables: Record<string, string>,
): ActionConfig {
  return {
    script: getActionScript(action),
    script_id: getActionScriptId(action) || undefined,
    variables,
  };
}

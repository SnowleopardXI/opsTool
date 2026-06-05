import type { ActionConfig, ActionValue } from "./types";

export function isActionConfig(action: ActionValue | undefined): action is ActionConfig {
  return typeof action === "object" && action !== null && "script" in action;
}

export function getActionScript(action: ActionValue | undefined): string {
  return typeof action === "string" ? action : action?.script ?? "";
}

export function getActionVariables(action: ActionValue | undefined): Record<string, string> {
  return isActionConfig(action) ? { ...action.variables } : {};
}

export function withActionScript(action: ActionValue | undefined, script: string): ActionValue {
  const variables = getActionVariables(action);
  if (Object.keys(variables).length === 0 && typeof action === "string") {
    return script;
  }
  return { script, variables };
}

export function withActionVariables(
  action: ActionValue | undefined,
  variables: Record<string, string>,
): ActionConfig {
  return {
    script: getActionScript(action),
    variables,
  };
}

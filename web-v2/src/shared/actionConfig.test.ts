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
import { describe, expect, it } from "vitest";

import {
  actionVariableValuesKey,
  getActionScript,
  getActionScriptId,
  getActionVariables,
  isActionConfig,
  isSharedAction,
  resolveActionVariableValues,
  withActionScript,
  withActionScriptId,
  withActionVariables,
} from "./actionConfig";

describe("action configuration", () => {
  it("distinguishes string, inline, and shared actions", () => {
    expect(isActionConfig("uptime")).toBe(false);
    expect(isActionConfig({ script: "uptime", variables: {} })).toBe(true);
    expect(isSharedAction({ script: "", script_id: " shared ", variables: {} })).toBe(true);
    expect(isSharedAction({ script: "uptime", variables: {} })).toBe(false);
  });

  it("reads scripts, trimmed shared ids, and copied variables", () => {
    const action = { script: "echo {{name}}", script_id: " common ", variables: { name: "world" } };
    expect(getActionScript(action)).toBe("echo {{name}}");
    expect(getActionScriptId(action)).toBe("common");
    const variables = getActionVariables(action);
    expect(variables).toEqual({ name: "world" });
    expect(variables).not.toBe(action.variables);
  });

  it("keeps defaults for missing user values and preserves explicit empty values", () => {
    const action = { script: "", variables: { region: "cn", token: "default" } };
    expect(resolveActionVariableValues(action, { token: "" })).toEqual({ region: "cn", token: "" });
  });

  it("updates script, shared id, and variables without losing unrelated fields", () => {
    const action = { script: "old", script_id: "shared", variables: { env: "prod" } };
    expect(withActionScript(action, "new")).toEqual({ script: "new", script_id: undefined, variables: { env: "prod" } });
    expect(withActionScriptId(action, "next")).toEqual({ script: "old", script_id: "next", variables: { env: "prod" } });
    expect(withActionVariables(action, { env: "test" })).toEqual({ script: "old", script_id: "shared", variables: { env: "test" } });
  });

  it("builds collision-safe personal-value keys", () => {
    expect(actionVariableValuesKey("a/b", "c", "d", "e")).not.toBe(
      actionVariableValuesKey("a", "b/c", "d", "e"),
    );
  });
});

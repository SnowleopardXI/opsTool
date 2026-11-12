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
import type { ServiceConfig } from "./shared/types";
import { createServiceEditorDraft, saveServiceDraft } from "./serviceConfig";

const existing: ServiceConfig = {
  location: "/srv/api",
  use_sudo: false,
  health_check: {
    script: "curl localhost",
    variables: { port: "8080" },
    timeout_seconds: 10,
  },
  actions: {
    restart: "systemctl restart api",
  },
};

describe("service configuration", () => {
  it("creates a service with empty actions", () => {
    expect(saveServiceDraft(undefined, {
      ...createServiceEditorDraft(),
      name: "worker",
      location: "/srv/worker",
    })).toEqual({
      name: "worker",
      config: {
        location: "/srv/worker",
        use_sudo: false,
        health_check: null,
        actions: {},
      },
    });
  });

  it("edits service settings while preserving actions and health variables", () => {
    const result = saveServiceDraft(existing, {
      ...createServiceEditorDraft("api", existing),
      useSudo: true,
      healthCheckScript: "curl localhost/ready",
      healthCheckTimeout: "30",
    });

    expect(result.config.actions).toEqual(existing.actions);
    expect(result.config.health_check).toEqual({
      script: "curl localhost/ready",
      variables: { port: "8080" },
      timeout_seconds: 30,
    });
    expect(result.config.use_sudo).toBe(true);
  });

  it("rejects route-unsafe names and invalid health checks", () => {
    expect(() => saveServiceDraft(undefined, {
      ...createServiceEditorDraft(),
      name: "api/v2",
    })).toThrow("/");
    expect(() => saveServiceDraft(undefined, {
      ...createServiceEditorDraft(),
      name: "api",
      healthCheckEnabled: true,
    })).toThrow("检查脚本");
  });

  it("stores a shared health-check script without requiring inline content", () => {
    const result = saveServiceDraft(existing, {
      ...createServiceEditorDraft("api", existing),
      healthCheckScript: "",
      healthCheckScriptId: "2",
    });

    expect(result.config.health_check).toEqual({
      script: "",
      script_id: "2",
      variables: { port: "8080" },
      timeout_seconds: 10,
    });
  });
});

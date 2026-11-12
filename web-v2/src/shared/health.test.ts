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

import { healthTitle, summarizeVmHealth } from "./health";
import type { VMConfig } from "./types";

const vm: VMConfig = {
  ip: "10.0.0.1",
  user: "ops",
  port: 22,
  health_check: { script: "true", variables: {}, timeout_seconds: 10 },
  services: {
    api: {
      location: "/srv/api",
      use_sudo: false,
      health_check: { script: "true", variables: {}, timeout_seconds: 10 },
      actions: {},
    },
  },
};

describe("health presentation", () => {
  it("describes unconfigured, running, healthy, and failed checks", () => {
    expect(healthTitle(undefined, false)).toBe("No health check configured");
    expect(healthTitle(undefined, true)).toBe("Checking health");
    expect(healthTitle({ status: "healthy", duration_seconds: 2 } as never, true)).toBe("Healthy in 2s");
    expect(healthTitle({ status: "unhealthy", error: "timeout" } as never, true)).toBe("timeout");
  });

  it("returns the VM failure before considering services", () => {
    expect(
      summarizeVmHealth("lab", "vm1", vm, { status: "unhealthy", error: "offline" } as never, {}),
    ).toEqual({ status: "unhealthy", title: "offline" });
  });

  it("warns when the VM is healthy but a service is unhealthy", () => {
    const summary = summarizeVmHealth(
      "lab",
      "vm1",
      vm,
      { status: "healthy" } as never,
      { "lab/vm1/api": { status: "unhealthy" } as never },
    );
    expect(summary.status).toBe("warning");
    expect(summary.title).toContain("api");
  });

  it("stays healthy when every configured service is healthy", () => {
    expect(
      summarizeVmHealth(
        "lab",
        "vm1",
        vm,
        { status: "healthy" } as never,
        { "lab/vm1/api": { status: "healthy" } as never },
      ).status,
    ).toBe("healthy");
  });
});

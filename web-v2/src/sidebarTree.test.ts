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

import type { SiteConfig } from "./shared/types";
import { buildSidebarTree, isSidebarNodeExpanded, tagTextColor, UNTAGGED_SIDEBAR_GROUP } from "./sidebarTree";

const configs: Record<string, SiteConfig> = {
  beta: {
    site: "beta",
    tag: "Production",
    vms: {
      "api-02": {
        ip: "10.0.0.2",
        user: "ops",
        port: 22,
        services: {
          worker: { location: "/srv/worker", actions: { restart: "restart", status: "status" } },
        },
      },
    },
  },
  alpha: {
    site: "alpha",
    tag: "Production",
    vms: {},
  },
  legacy: {
    site: "legacy",
    tag: "",
    vms: {},
  },
};

describe("sidebar resource tree", () => {
  it("keeps tag bar text legible on light and dark colors", () => {
    expect(tagTextColor("#ffffff")).toBe("#000000");
    expect(tagTextColor("#000000")).toBe("#ffffff");
    expect(tagTextColor("#ef4444")).toBe("#000000");
  });

  it("starts every level collapsed and temporarily expands nodes while searching", () => {
    const keys = ["tag:Production", "site:alpha", "vm:alpha/vm1", "service:alpha/vm1/api"];
    for (const key of keys) {
      expect(isSidebarNodeExpanded({}, key, "")).toBe(false);
      expect(isSidebarNodeExpanded({ [key]: true }, key, "")).toBe(true);
      expect(isSidebarNodeExpanded({ [key]: false }, key, " VM ")).toBe(true);
    }
  });

  it("groups sites by tag, sorts them, and puts untagged sites last", () => {
    const groups = buildSidebarTree(configs);

    expect(groups.map((group) => group.tag)).toEqual(["Production", UNTAGGED_SIDEBAR_GROUP]);
    expect(groups[0].sites.map((site) => site.config.site)).toEqual(["alpha", "beta"]);
  });

  it("does not search action names", () => {
    const groups = buildSidebarTree(configs, "restart");

    expect(groups).toEqual([]);
  });

  it("fuzzy-matches tokens across tag and resource fields", () => {
    const groups = buildSidebarTree(configs, "prd ap2 wkr");

    expect(groups).toHaveLength(1);
    expect(groups[0].sites[0].config.site).toBe("beta");
    expect(groups[0].sites[0].vms[0].name).toBe("api-02");
    expect(groups[0].sites[0].vms[0].services[0]).toMatchObject({
      name: "worker",
      actions: ["restart", "status"],
    });
  });
});

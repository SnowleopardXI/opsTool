import { describe, expect, it } from "vitest";

import type { SiteConfig } from "./shared/types";
import { buildSidebarTree, UNTAGGED_SIDEBAR_GROUP } from "./sidebarTree";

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
  it("groups sites by tag, sorts them, and puts untagged sites last", () => {
    const groups = buildSidebarTree(configs);

    expect(groups.map((group) => group.tag)).toEqual(["Production", UNTAGGED_SIDEBAR_GROUP]);
    expect(groups[0].sites.map((site) => site.config.site)).toEqual(["alpha", "beta"]);
  });

  it("keeps the service hierarchy when an action matches the search", () => {
    const groups = buildSidebarTree(configs, "restart");

    expect(groups).toHaveLength(1);
    expect(groups[0].sites[0].config.site).toBe("beta");
    expect(groups[0].sites[0].vms[0].name).toBe("api-02");
    expect(groups[0].sites[0].vms[0].services[0]).toMatchObject({
      name: "worker",
      actions: ["restart"],
    });
  });

  it("fuzzy-matches tokens across tag and resource fields", () => {
    const groups = buildSidebarTree(configs, "prd ap2 rstrt");

    expect(groups).toHaveLength(1);
    expect(groups[0].sites[0].config.site).toBe("beta");
    expect(groups[0].sites[0].vms[0].name).toBe("api-02");
    expect(groups[0].sites[0].vms[0].services[0]).toMatchObject({
      name: "worker",
      actions: ["restart"],
    });
  });
});

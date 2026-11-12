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
import { createVmEditorDraft, saveVmDraft } from "./siteVmConfig";

const config: SiteConfig = {
  site: "lab",
  tag: "",
  vms: {
    existing: {
      ip: "10.0.0.1",
      user: "root",
      port: 22,
      password: "old",
      key_ref: "lab-key",
      health_check: { script: "true", variables: {}, timeout_seconds: 10 },
      services: {
        api: { location: "/srv/api", actions: {} },
      },
    },
  },
};

describe("site VM configuration", () => {
  it("creates a VM with an empty service map", () => {
    const saved = saveVmDraft(config, null, {
      ...createVmEditorDraft(),
      name: "worker",
      ip: "10.0.0.2",
      user: "ops",
      port: "2222",
      password: "secret",
    });

    expect(saved.vms.worker).toEqual({
      ip: "10.0.0.2",
      user: "ops",
      port: 2222,
      password: "secret",
      key: undefined,
      key_ref: undefined,
      putty_key: undefined,
      putty_key_ref: undefined,
      jump_site: undefined,
      jump_vm: undefined,
      health_check: null,
      services: {},
    });
  });

  it("edits connection details without removing services or health checks", () => {
    const saved = saveVmDraft(config, "existing", {
      ...createVmEditorDraft("existing", config.vms.existing),
      ip: "10.0.0.9",
      password: "",
    });

    expect(saved.vms.existing.key_ref).toBe("lab-key");
    expect(saved.vms.existing.key).toBeUndefined();
    expect(saved.vms.existing.ip).toBe("10.0.0.9");
    expect(saved.vms.existing.password).toBeUndefined();
    expect(saved.vms.existing.services).toEqual(config.vms.existing.services);
    expect(saved.vms.existing.health_check).toEqual(config.vms.existing.health_check);
  });

  it("rejects duplicate VM names", () => {
    expect(() => saveVmDraft(config, null, {
      ...createVmEditorDraft(),
      name: "existing",
      ip: "10.0.0.2",
      user: "ops",
      password: "secret",
    })).toThrow("已存在");
  });

  it("rejects renaming a VM over another existing VM", () => {
    const withSecondVm: SiteConfig = {
      ...config,
      vms: {
        ...config.vms,
        target: { ...config.vms.existing, ip: "10.0.0.2" },
      },
    };
    expect(() => saveVmDraft(withSecondVm, "existing", {
      ...createVmEditorDraft("existing", withSecondVm.vms.existing),
      name: "target",
    })).toThrow("已存在");
  });

  it("requires authentication usable by backend SSH connections", () => {
    expect(() => saveVmDraft(config, null, {
      ...createVmEditorDraft(),
      name: "worker",
      ip: "10.0.0.2",
      user: "ops",
      puttyKey: "putty-only",
    })).toThrow("OpenSSH");
  });

  it("rejects VM names that cannot be addressed by API routes", () => {
    expect(() => saveVmDraft(config, null, {
      ...createVmEditorDraft(),
      name: "group/worker",
      ip: "10.0.0.2",
      user: "ops",
      password: "secret",
    })).toThrow("/");
  });

  it("renames an existing VM while preserving its nested config", () => {
    const saved = saveVmDraft(config, "existing", {
      ...createVmEditorDraft("existing", config.vms.existing),
      name: "renamed",
    });

    expect(saved.vms.existing).toBeUndefined();
    expect(saved.vms.renamed.services).toEqual(config.vms.existing.services);
  });

  it("updates health checks while preserving their variables", () => {
    const saved = saveVmDraft(config, "existing", {
      ...createVmEditorDraft("existing", config.vms.existing),
      healthCheckScript: "echo ready",
      healthCheckTimeout: "30",
    });

    expect(saved.vms.existing.health_check).toEqual({
      script: "echo ready",
      variables: {},
      timeout_seconds: 30,
    });
  });

  it("preserves a shared VM health-check selection", () => {
    const sharedConfig: SiteConfig = {
      ...config,
      vms: {
        existing: {
          ...config.vms.existing,
          health_check: { script: "", script_id: "2", variables: { service: "vm" }, timeout_seconds: 10 },
        },
      },
    };
    const saved = saveVmDraft(sharedConfig, "existing", createVmEditorDraft("existing", sharedConfig.vms.existing));

    expect(saved.vms.existing.health_check).toEqual(sharedConfig.vms.existing.health_check);
  });

  it("stores a same-site direct jump VM", () => {
    const withJump: SiteConfig = {
      ...config,
      vms: {
        ...config.vms,
        jump: { ...config.vms.existing, ip: "10.0.0.254" },
      },
    };
    const saved = saveVmDraft(withJump, "existing", {
      ...createVmEditorDraft("existing", withJump.vms.existing),
      jumpVm: "jump",
    });
    expect(saved.vms.existing.jump_vm).toBe("jump");
    expect(saved.vms.existing.jump_site).toBeUndefined();
  });

  it("stores a cross-site direct jump VM", () => {
    const gatewaySite: SiteConfig = {
      site: "gateway",
      tag: "Infrastructure",
      vms: {
        bastion: { ...config.vms.existing, ip: "10.0.0.254" },
      },
    };
    const saved = saveVmDraft(config, "existing", {
      ...createVmEditorDraft("existing", config.vms.existing, config.site),
      jumpSite: gatewaySite.site,
      jumpVm: "bastion",
    }, {
      [config.site]: config,
      [gatewaySite.site]: gatewaySite,
    });

    expect(saved.vms.existing.jump_site).toBe("gateway");
    expect(saved.vms.existing.jump_vm).toBe("bastion");
  });

  it("rejects self and multi-hop jump VMs", () => {
    expect(() => saveVmDraft(config, "existing", {
      ...createVmEditorDraft("existing", config.vms.existing),
      jumpVm: "existing",
    })).toThrow("自身");

    const multiHop: SiteConfig = {
      ...config,
      vms: {
        ...config.vms,
        first: { ...config.vms.existing, ip: "10.0.0.2", jump_vm: "existing" },
      },
    };
    expect(() => saveVmDraft(multiHop, null, {
      ...createVmEditorDraft(),
      name: "target",
      ip: "10.0.0.3",
      user: "ops",
      password: "secret",
      jumpVm: "first",
    })).toThrow("一层");
  });

});

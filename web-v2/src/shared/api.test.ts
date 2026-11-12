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
import { beforeEach, describe, expect, it, vi } from "vitest";

const user = {
  id: 1,
  dc: "local",
  name: "admin",
  display_name: "Admin",
  is_dev: true,
  is_local_admin: true,
  all_sites: true,
  remote_access_all_sites: true,
  sites: [],
  remote_access_sites: [],
};

function response(ok: boolean, status: number, payload: unknown, statusText = "Error") {
  return {
    ok,
    status,
    statusText,
    json: vi.fn().mockResolvedValue(payload),
  } as unknown as Response;
}

describe("API client", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
    vi.stubGlobal("window", {
      location: {
        port: "5173",
        hostname: "localhost",
        origin: "http://localhost:5173",
        protocol: "http:",
        host: "localhost:5173",
      },
      sessionStorage: (() => {
        const values = new Map<string, string>();
        return { getItem: (key: string) => values.get(key) ?? null,
          setItem: (key: string, value: string) => values.set(key, value),
          removeItem: (key: string) => values.delete(key) };
      })(),
      dispatchEvent: vi.fn(),
    });
  });

  it("uses its own token immediately, restores it after reload, and clears it on logout", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response(true, 200, { ...user, access_token: "own-token", token_type: "bearer" }))
      .mockResolvedValue(response(true, 200, {}));
    vi.stubGlobal("fetch", fetchMock);
    let api = await import("./api");
    await api.login("local", "admin", "secret");
    vi.resetModules();
    api = await import("./api");
    await api.getCurrentUser();
    expect(fetchMock.mock.lastCall![1]).toMatchObject({ credentials: "omit", headers: { Authorization: "Bearer own-token" } });
    const socketMock = vi.fn(function () { return { addEventListener: vi.fn() }; });
    vi.stubGlobal("WebSocket", socketMock);
    api.vmShellSocket("lab", "vm");
    expect(socketMock).toHaveBeenCalledWith("ws://localhost:8000/ws/shell/lab/vm", ["maintain-tool.token.own-token"]);
    await api.logout();
    await api.getCurrentUser();
    expect(fetchMock.mock.lastCall![1].headers).not.toHaveProperty("Authorization");
  });

  it("authenticates file downloads and uploads without cookies", async () => {
    window.sessionStorage.setItem("maintain-tool:access-token", "file-token");
    const fetchMock = vi.fn().mockResolvedValue(response(false, 403, { detail: "denied" }));
    vi.stubGlobal("fetch", fetchMock);
    const api = await import("./api");
    await expect(api.downloadSftp("lab", "vm", "/tmp/a")).rejects.toMatchObject({ status: 403 });
    expect(fetchMock.mock.lastCall![1]).toMatchObject({ credentials: "omit", headers: { Authorization: "Bearer file-token" } });
    const xhr = { open: vi.fn(), setRequestHeader: vi.fn(), upload: {}, withCredentials: true,
      status: 200, responseText: '{"remote_path":"/tmp/a","size":1}',
      onload: () => {}, send: () => { xhr.onload(); } };
    vi.stubGlobal("XMLHttpRequest", vi.fn(function () { return xhr; }));
    await api.uploadSftp("lab", "vm", "/tmp", { name: "a", size: 1, type: "text/plain" } as File);
    expect(xhr.withCredentials).toBe(false);
    expect(xhr.setRequestHeader).toHaveBeenCalledWith("Authorization", "Bearer file-token");
  });

  it("passes the selected service to file operations so the server resolves sudo", async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(true, 200, {}));
    vi.stubGlobal("fetch", fetchMock);
    const api = await import("./api");
    await api.listSftp("lab", "vm", "/root", "root-files");
    await api.deleteSftp("lab", "vm", "/root/a", "root-files");
    await api.renameSftp("lab", "vm", "/root/a", "b", "root-files");
    await api.createSftpEntry("lab", "vm", "/root", "a", "file", "root-files");
    await api.openRemoteFile("lab", "vm", "/root/a", false, "root-files");
    await api.saveRemoteFile("lab", "vm", "/root/a", "data", true, "root-files");
    await api.diffRemoteFiles("lab", "vm", "/root/a", "/root/b", "root-files");
    await api.diffRemoteFileWithContent("lab", "vm", "/root/a", "draft", "data", "root-files");
    for (const [, options] of fetchMock.mock.calls) {
      expect(JSON.parse(options.body).service).toBe("root-files");
    }
    await api.deleteSftp("lab", "vm", "/tmp/a");
    expect(JSON.parse(fetchMock.mock.lastCall![1].body)).not.toHaveProperty("service");
  });

  it("sends JSON requests without cookies to the development backend", async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(true, 200, []));
    vi.stubGlobal("fetch", fetchMock);
    const api = await import("./api");
    await expect(api.listConfigs()).resolves.toEqual([]);
    expect(fetchMock).toHaveBeenCalledWith(
      "http://localhost:8000/api/configs",
      expect.objectContaining({ credentials: "omit", headers: expect.objectContaining({ "Content-Type": "application/json" }) }),
    );
  });

  it("loads console config and action values from one state endpoint", async () => {
    const payload = {
      combined: { configs: {}, scripts: { scripts: [] }, tag_colors: { Production: "#12abef" },
        tags: [{ name: "Production", color: "#12abef", site_count: 2 }] },
      action_variable_values: [],
    };
    const fetchMock = vi.fn().mockResolvedValue(response(true, 200, payload));
    vi.stubGlobal("fetch", fetchMock);
    const api = await import("./api");

    await expect(api.getConsoleState()).resolves.toEqual(payload);
    expect(fetchMock).toHaveBeenCalledWith(
      "http://localhost:8000/api/configs/console-state",
      expect.objectContaining({ credentials: "omit" }),
    );
  });

  it("sends a site tag color update as JSON", async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(true, 200, { tag: "Production", color: "#12abef" }));
    vi.stubGlobal("fetch", fetchMock);
    const api = await import("./api");

    await expect(api.updateSiteTagColor("lab", "#12abef")).resolves.toEqual({ tag: "Production", color: "#12abef" });
    expect(fetchMock).toHaveBeenCalledWith(
      "http://localhost:8000/api/configs/lab/tag-color",
      expect.objectContaining({ method: "PUT", body: JSON.stringify({ color: "#12abef" }) }),
    );
  });

  it("uses dedicated TAG management endpoints for create, rename, color and delete", async () => {
    const tag = { name: "Production", color: "#123456", site_count: 0 };
    const fetchMock = vi.fn().mockResolvedValue(response(true, 200, tag));
    vi.stubGlobal("fetch", fetchMock);
    const api = await import("./api");
    await api.createTag("Production", "#123456");
    await api.renameTag("Production", "Prod");
    await api.updateTagColor("Prod", "#abcdef");
    await api.deleteTag("Prod");
    expect(fetchMock.mock.calls.map(([url, options]) => [url, options.method, JSON.parse(options.body)])).toEqual([
      ["http://localhost:8000/api/configs/tags", "POST", { tag: "Production", color: "#123456" }],
      ["http://localhost:8000/api/configs/tags/rename", "POST", { tag: "Production", new_tag: "Prod" }],
      ["http://localhost:8000/api/configs/tags/color", "PUT", { tag: "Prod", color: "#abcdef" }],
      ["http://localhost:8000/api/configs/tags/delete", "POST", { tag: "Prod" }],
    ]);
  });

  it("loads the SSH idle policy and closes the current user's SSH connections", async () => {
    const policy = { idle_timeout_seconds: 600, prompt_timeout_seconds: 60 };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response(true, 200, policy))
      .mockResolvedValueOnce(response(true, 200, { closed_ssh: 2 }));
    vi.stubGlobal("fetch", fetchMock);
    const api = await import("./api");

    await expect(api.getSshSessionPolicy()).resolves.toEqual(policy);
    await expect(api.closeCurrentUserSshConnections()).resolves.toEqual({ closed_ssh: 2 });
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "http://localhost:8000/api/connections/ssh/session-policy",
      expect.objectContaining({ credentials: "omit" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "http://localhost:8000/api/connections/ssh/close-all",
      expect.objectContaining({ credentials: "omit", keepalive: true, method: "POST" }),
    );
  });

  it("closes the current user's SFTP connections with a keepalive request", async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(true, 200, { closed_sftp: 2 }));
    vi.stubGlobal("fetch", fetchMock);
    const api = await import("./api");

    await expect(api.closeCurrentUserSftpConnections(true)).resolves.toEqual({ closed_sftp: 2 });
    expect(fetchMock).toHaveBeenCalledWith(
      "http://localhost:8000/api/connections/sftp/close-all",
      expect.objectContaining({ credentials: "omit", keepalive: true, method: "POST" }),
    );
  });

  it("requests OSS metadata with the complete encoded object key and session authentication", async () => {
    window.sessionStorage.setItem("maintain-tool:access-token", "metadata-token");
    const fetchMock = vi.fn().mockResolvedValue(response(true, 200, { metadata: { project: "fixture" } }));
    vi.stubGlobal("fetch", fetchMock);
    const api = await import("./api");
    const key = "目录/a +%?.txt";
    await expect(api.getOssObjectDetails("lab", "one", "fixture-bucket", key))
      .resolves.toEqual({ metadata: { project: "fixture" } });
    const [url, options] = fetchMock.mock.lastCall!;
    expect(new URL(url).pathname).toBe("/api/oss/lab/one/objects/metadata");
    expect(new URL(url).searchParams.get("key")).toBe(key);
    expect(new URL(url).searchParams.get("bucket")).toBe("fixture-bucket");
    expect(options).toMatchObject({ credentials: "omit", headers: { Authorization: "Bearer metadata-token" } });
  });

  it("throws ApiError and signals authentication for a current protected request", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(false, 401, { detail: "expired" })));
    const api = await import("./api");
    await expect(api.listConfigs()).rejects.toMatchObject({ name: "ApiError", status: 401, message: "expired" });
    expect(window.dispatchEvent).toHaveBeenCalledOnce();
  });

  it("does not signal authentication for the current-user probe", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(false, 401, { detail: "missing" })));
    const api = await import("./api");
    await expect(api.getCurrentUser()).rejects.toMatchObject({ status: 401 });
    expect(window.dispatchEvent).not.toHaveBeenCalled();
  });

  it("ignores a stale pre-login 401 after login advances the session generation", async () => {
    let finishOldRequest: (value: Response) => void = () => undefined;
    const oldRequest = new Promise<Response>((resolve) => {
      finishOldRequest = resolve;
    });
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(() => oldRequest)
      .mockResolvedValueOnce(response(true, 200, { ...user, access_token: "own-token", token_type: "bearer" }));
    vi.stubGlobal("fetch", fetchMock);

    const api = await import("./api");
    const pending = api.listConfigs();
    await expect(api.login("local", "admin", "secret")).resolves.toEqual(user);
    finishOldRequest(response(false, 401, { detail: "stale" }));
    await expect(pending).rejects.toMatchObject({ status: 401 });
    expect(window.dispatchEvent).not.toHaveBeenCalled();
  });

  it("uses VM-specific config endpoints for create, update, and delete", async () => {
    const siteConfig = { site: "lab", tag: "", vms: {} };
    const vmConfig = { ip: "10.0.0.1", user: "ops", port: 22, password: "secret", services: {} };
    const fetchMock = vi.fn().mockResolvedValue(response(true, 200, siteConfig));
    vi.stubGlobal("fetch", fetchMock);

    const api = await import("./api");
    await api.createVmConfig("lab", "vm one", vmConfig);
    await api.updateVmConfig("lab", "vm one", vmConfig);
    await api.renameVmConfig("lab", "vm one", "vm two", vmConfig);
    await api.deleteVmConfig("lab", "vm one");

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "http://localhost:8000/api/configs/lab/vms/vm%20one",
      expect.objectContaining({ method: "POST", body: JSON.stringify(vmConfig) }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "http://localhost:8000/api/configs/lab/vms/vm%20one",
      expect.objectContaining({ method: "PUT", body: JSON.stringify(vmConfig) }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "http://localhost:8000/api/configs/lab/vms/vm%20one/rename",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ new_vm: "vm two", config: vmConfig }) }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      "http://localhost:8000/api/configs/lab/vms/vm%20one",
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("loads details, renames, and deletes global keys through encoded key paths", async () => {
    const renamed = { alias: "生产 密钥", format: "openssh" };
    const details = {
      alias: "旧 密钥",
      usages: [{ site: "lab", vm: "vm1", field: "key_ref" }],
    };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response(true, 200, details))
      .mockResolvedValueOnce(response(true, 200, renamed))
      .mockResolvedValueOnce(response(true, 200, { status: "deleted" }));
    vi.stubGlobal("fetch", fetchMock);

    const api = await import("./api");
    await expect(api.getGlobalKeyDetails("旧 密钥")).resolves.toEqual(details);
    await expect(api.renameGlobalKey("旧 密钥", "生产 密钥")).resolves.toEqual(renamed);
    await expect(api.deleteGlobalKey("生产 密钥")).resolves.toEqual({ status: "deleted" });

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "http://localhost:8000/api/keys/%E6%97%A7%20%E5%AF%86%E9%92%A5/references",
      expect.objectContaining({ credentials: "omit" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "http://localhost:8000/api/keys/%E6%97%A7%20%E5%AF%86%E9%92%A5",
      expect.objectContaining({ method: "PATCH", body: JSON.stringify({ alias: "生产 密钥" }) }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "http://localhost:8000/api/keys/%E7%94%9F%E4%BA%A7%20%E5%AF%86%E9%92%A5",
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("uses service- and action-specific config endpoints for CRUD and rename", async () => {
    const siteConfig = { site: "lab", tag: "", vms: {} };
    const serviceConfig = { location: "/srv/api", use_sudo: false, health_check: null, actions: {} };
    const fetchMock = vi.fn().mockResolvedValue(response(true, 200, siteConfig));
    vi.stubGlobal("fetch", fetchMock);

    const api = await import("./api");
    await api.createServiceConfig("lab", "vm one", "api v1", serviceConfig);
    await api.updateServiceConfig("lab", "vm one", "api v1", serviceConfig);
    await api.renameServiceConfig("lab", "vm one", "api v1", "api v2", serviceConfig);
    await api.deleteServiceConfig("lab", "vm one", "api v2");
    await api.createActionConfig("lab", "vm one", "api v2", "restart now", "systemctl restart api");
    await api.updateActionConfig("lab", "vm one", "api v2", "restart now", "systemctl restart api --no-block");
    await api.renameActionConfig("lab", "vm one", "api v2", "restart now", "restart", "systemctl restart api --no-block");
    await api.deleteActionConfig("lab", "vm one", "api v2", "restart");

    const base = "http://localhost:8000/api/configs/lab/vms/vm%20one/services/api%20v1";
    expect(fetchMock).toHaveBeenNthCalledWith(1, base, expect.objectContaining({ method: "POST" }));
    expect(fetchMock).toHaveBeenNthCalledWith(2, base, expect.objectContaining({ method: "PUT" }));
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      `${base}/rename`,
      expect.objectContaining({ method: "POST", body: JSON.stringify({ new_service: "api v2", config: serviceConfig }) }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      "http://localhost:8000/api/configs/lab/vms/vm%20one/services/api%20v2",
      expect.objectContaining({ method: "DELETE" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      5,
      "http://localhost:8000/api/configs/lab/vms/vm%20one/services/api%20v2/actions/restart%20now",
      expect.objectContaining({ method: "POST", body: JSON.stringify("systemctl restart api") }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      6,
      "http://localhost:8000/api/configs/lab/vms/vm%20one/services/api%20v2/actions/restart%20now",
      expect.objectContaining({ method: "PUT", body: JSON.stringify("systemctl restart api --no-block") }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      7,
      "http://localhost:8000/api/configs/lab/vms/vm%20one/services/api%20v2/actions/restart%20now/rename",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ new_action: "restart", config: "systemctl restart api --no-block" }) }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      8,
      "http://localhost:8000/api/configs/lab/vms/vm%20one/services/api%20v2/actions/restart",
      expect.objectContaining({ method: "DELETE" }),
    );
  });
});

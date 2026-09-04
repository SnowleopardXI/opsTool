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
      dispatchEvent: vi.fn(),
    });
  });

  it("sends JSON requests with cookies to the development backend", async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(true, 200, []));
    vi.stubGlobal("fetch", fetchMock);
    const api = await import("./api");
    await expect(api.listConfigs()).resolves.toEqual([]);
    expect(fetchMock).toHaveBeenCalledWith(
      "http://localhost:8000/api/configs",
      expect.objectContaining({ credentials: "include", headers: expect.objectContaining({ "Content-Type": "application/json" }) }),
    );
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
      .mockResolvedValueOnce(response(true, 200, user));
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
      "http://localhost:8000/api/configs/lab/vms/vm%20one",
      expect.objectContaining({ method: "DELETE" }),
    );
  });
});

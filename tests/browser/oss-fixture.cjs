const info = { endpoint: "https://s3.example.invalid", bucket: "fixture-bucket", region: "us-east-1", path_style: true, verify_ssl: true };

async function installOssFixture(page, { access = true, readOnly = false, admin = false, failConnection = false, failMetadata = false, ssh = false, failUploadAt = 0 } = {}) {
  const state = {
    instances: { primary: { ...info }, backup: { ...info, region: "backup" } },
    buckets: ["fixture-bucket"],
    objects: { "fixture.txt": "fixture contents\n" },
    metadata: { "fixture.txt": { project: "fixture", owner: "fixture user" } },
    requests: [],
    unexpected: [],
    disconnected: [],
    debugOss: [{
      id: "oss-fixture", kind: "oss", site: "FixtureSite", vm: "", instance: "primary",
      bucket: "fixture-bucket", endpoint: info.endpoint, state: "idle",
      owner_user_id: 101, owner_username: "fixture/oss-user", owner_display_name: "OSS Fixture User",
      started_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
      message: "Instance: primary; Bucket: fixture-bucket",
    }],
  };
  const { createBatchFixture } = await import("./oss-batch-fixture.mjs");
  const batchResponse = createBatchFixture(state);
  let uploadCount = 0;
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const pathname = url.pathname;
    const method = request.method();
    const respond = (body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    state.requests.push({ pathname, method, params: Object.fromEntries(url.searchParams) });
    if (method === "OPTIONS") return route.fulfill({ status: 204 });
    if (pathname === "/api/announcements" && method === "GET") return respond([]);
    if (/\/api\/oss\/FixtureSite\/[^/]+\/jobs\/fixture-batch\/download$/.test(pathname)) return route.fulfill({
      status: 200, contentType: "application/zip", body: "mock ZIP download; contents verified by backend tests",
      headers: { "Content-Disposition": 'attachment; filename="batch-download.zip"' },
    });
    const batch = batchResponse(pathname, method, method === "POST" ? request.postDataJSON() : undefined);
    if (batch !== undefined) return respond(batch);
    if (pathname === "/api/auth/me") return respond({
      id: 101, dc: "fixture", name: "oss-user", display_name: "OSS Fixture User",
      is_dev: admin, is_local_admin: admin, all_sites: true, sites: [],
      remote_access_all_sites: ssh, remote_access_sites: [],
      file_access_all_sites: false, file_access_sites: [],
      oss_access_all_sites: access, oss_access_sites: [],
      oss_read_only_all_sites: readOnly, oss_read_only_sites: [],
    });
    if (pathname === "/api/version") return respond({ version: "fixture" });
    if (ssh && pathname === "/api/connections/ssh/session-policy") return respond({
      idle_timeout_seconds: 600, prompt_timeout_seconds: 60,
    });
    if (ssh && pathname === "/api/connections/ssh/close-all") return respond({ closed_ssh: 0 });
    if (pathname === "/api/debug/connections") return respond({ ssh: [], sftp: [], oss: state.debugOss });
    if (pathname === "/api/debug/connections/oss/oss-fixture/close") {
      state.debugOss = [];
      return respond({ closed: true });
    }
    if (pathname === "/api/debug/connections/close-all") {
      const count = state.debugOss.length;
      state.debugOss = [];
      return respond({ closed_ssh: 0, closed_sftp_pool: false, closed_oss: count });
    }
    if (pathname === "/api/configs/console-state") return respond({
      combined: { configs: { FixtureSite: { site: "FixtureSite", tag: "Fixture", vms: ssh ? {
        FixtureVM: { ip: "192.0.2.10", user: "fixture", port: 22, services: {} },
      } : {} } },
        scripts: { scripts: [] }, tags: [], tag_colors: {} }, action_variable_values: [],
    });
    if (pathname === "/api/oss/FixtureSite/instances") return respond({
      instances: state.instances, read_only: readOnly, can_manage_instances: admin,
    });
    if (pathname === "/api/oss/disconnect") {
      state.disconnected.push(request.postDataJSON().instance);
      return respond({ closed: 1 });
    }
    if (pathname.startsWith("/api/configs/FixtureSite/oss/")) {
      const name = decodeURIComponent(pathname.split("/").pop());
      if (method === "DELETE") delete state.instances[name];
      else {
        const { access_key, secret_key, ...settings } = request.postDataJSON();
        state.instances[name] = settings;
      }
      return respond(state.instances[name] || { deleted: name });
    }
    if (/\/api\/oss\/FixtureSite\/[^/]+\/buckets$/.test(pathname)) {
      if (failConnection) return respond({ detail: "Fixture connection failed" }, 502);
      if (method === "GET") return respond({ buckets: state.buckets });
      if (method === "POST") {
        state.buckets.push(request.postDataJSON().bucket);
        return respond({});
      }
      state.buckets = state.buckets.filter((bucket) => bucket !== url.searchParams.get("bucket"));
      return respond({});
    }
    if (/\/api\/oss\/FixtureSite\/[^/]+\/objects\/metadata$/.test(pathname)) {
      if (failMetadata) return respond({ detail: "Fixture metadata request failed" }, 502);
      const key = url.searchParams.get("key");
      if (!Object.hasOwn(state.objects, key)) return respond({ detail: "Object not found" }, 404);
      return respond({
        bucket: url.searchParams.get("bucket"), key, size: Buffer.byteLength(state.objects[key]),
        modified_at: "2026-01-01T00:00:00Z", content_type: "text/plain", etag: '"fixture-etag"',
        content_disposition: "", content_encoding: "", cache_control: "max-age=60", expires: null,
        storage_class: "", version_id: "", server_side_encryption: "",
        metadata: state.metadata[key] || {},
      });
    }
    if (/\/api\/oss\/FixtureSite\/[^/]+\/objects$/.test(pathname)) {
      if (failConnection) return respond({ detail: "Fixture connection failed" }, 502);
      const key = url.searchParams.get("key");
      if (method === "PUT") {
        if (++uploadCount === failUploadAt) return respond({ detail: "Fixture upload failed" }, 502);
        state.objects[key] = request.postData();
        return respond({ key, size: Buffer.byteLength(state.objects[key]) });
      }
      if (method === "DELETE") {
        delete state.objects[key];
        return respond({ deleted: key });
      }
      const prefix = url.searchParams.get("prefix") || "";
      const prefixes = new Set();
      const objects = [];
      for (const [name, text] of Object.entries(state.objects)) {
        if (!name.startsWith(prefix) || name === prefix) continue;
        const relative = name.slice(prefix.length);
        const slash = relative.indexOf("/");
        if (slash >= 0) prefixes.add(prefix + relative.slice(0, slash + 1));
        else objects.push({ key: name, size: Buffer.byteLength(text), modified_at: "2026-01-01T00:00:00Z" });
      }
      return respond({ prefixes: [...prefixes], continuation: "", objects });
    }
    if (/\/api\/oss\/FixtureSite\/[^/]+\/download$/.test(pathname)) return route.fulfill({
      status: 200, contentType: "application/octet-stream",
      headers: { "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(url.searchParams.get("key").split("/").pop())}` },
      body: state.objects[url.searchParams.get("key")],
    });
    if (pathname === "/api/groups" && method === "GET") return respond([]);
    if (pathname === "/api/users" && method === "GET") return respond([]);
    if (pathname === "/api/groups" && method === "POST") {
      state.createdGroup = request.postDataJSON();
      return respond({ id: 1, user_count: 0, ...state.createdGroup }, 201);
    }
    state.unexpected.push({ pathname, method });
    return respond({ detail: "Unexpected fixture request" }, 404);
  });
  return state;
}

module.exports = { installOssFixture };

const info = { endpoint: "https://s3.example.invalid", region: "us-east-1", path_style: true, verify_ssl: true };

async function installOssFixture(page, { access = true, readOnly = false, admin = false, failConnection = false } = {}) {
  const state = {
    instances: { primary: { ...info }, backup: { ...info, region: "backup" } },
    buckets: ["fixture-bucket"],
    objects: { "fixture.txt": "fixture contents\n" },
    requests: [],
    unexpected: [],
    disconnected: [],
  };
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const pathname = url.pathname;
    const method = request.method();
    const respond = (body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    state.requests.push({ pathname, method });
    if (method === "OPTIONS") return route.fulfill({ status: 204 });
    if (pathname === "/api/auth/me") return respond({
      id: 101, dc: "fixture", name: "oss-user", display_name: "OSS Fixture User",
      is_dev: admin, is_local_admin: admin, all_sites: true, sites: [],
      remote_access_all_sites: false, remote_access_sites: [],
      file_access_all_sites: false, file_access_sites: [],
      oss_access_all_sites: access, oss_access_sites: [],
      oss_read_only_all_sites: readOnly, oss_read_only_sites: [],
    });
    if (pathname === "/api/version") return respond({ version: "fixture" });
    if (pathname === "/api/configs/console-state") return respond({
      combined: { configs: { FixtureSite: { site: "FixtureSite", tag: "Fixture", vms: {} } },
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
    if (/\/api\/oss\/FixtureSite\/[^/]+\/objects$/.test(pathname)) {
      const key = url.searchParams.get("key");
      if (method === "PUT") {
        state.objects[key] = request.postData();
        return respond({ key, size: Buffer.byteLength(state.objects[key]) });
      }
      if (method === "DELETE") {
        delete state.objects[key];
        return respond({ deleted: key });
      }
      return respond({ prefixes: [], continuation: "", objects: Object.entries(state.objects).map(([name, text]) => ({
        key: name, size: Buffer.byteLength(text), modified_at: "2026-01-01T00:00:00Z",
      })) });
    }
    if (/\/api\/oss\/FixtureSite\/[^/]+\/download$/.test(pathname)) return route.fulfill({
      status: 200, contentType: "application/octet-stream",
      headers: { "Content-Disposition": 'attachment; filename="fixture.txt"' },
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

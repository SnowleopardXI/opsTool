const { test, expect } = require("@playwright/test");
const { installOssFixture } = require("./oss-fixture.cjs");

async function loadVmFixture(page, { ip, readOnly }) {
  const state = await installOssFixture(page, { access: false, ssh: true, readOnly });
  const user = {
    id: 101, dc: "fixture", name: "viewer", display_name: "Fixture Viewer",
    is_dev: false, is_local_admin: false, all_sites: false, sites: ["fixturesite"],
    remote_access_all_sites: false, remote_access_sites: [],
    file_access_all_sites: false, file_access_sites: [], read_only: readOnly,
    navigation_all_sites: false, navigation_sites: [],
    oss_access_all_sites: false, oss_access_sites: [],
  };
  const consoleState = {
    combined: {
      configs: {
        FixtureSite: {
          site: "FixtureSite", tag: "Fixture",
          vms: { FixtureVM: { ip, user: "", port: 0, services: {} } },
        },
      },
      scripts: { scripts: [] }, tags: [], tag_colors: {},
    },
    action_variable_values: [],
  };
  const json = (body) => (route) => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify(body),
  });
  await page.route("**/api/auth/me", json(user));
  await page.route("**/api/configs/console-state", json(consoleState));
  return state;
}

for (const readOnly of [false, true]) {
  test(`VM IP is displayed for a ${readOnly ? "read-only" : "standard"} user without SSH or file access`, async ({ page }) => {
    const state = await loadVmFixture(page, { ip: "192.0.2.10", readOnly });
    await page.goto("/");
    const row = page.getByRole("row").filter({ has: page.getByRole("button", { name: "FixtureVM", exact: true }) });
    await expect(row.getByRole("cell", { name: "192.0.2.10", exact: true })).toBeVisible();
    await page.locator(".tree-tag-header").filter({ hasText: "Fixture" }).click();
    await page.locator(".tree-site-main").filter({ hasText: "FixtureSite" }).click();
    await expect(row.getByRole("cell", { name: "192.0.2.10", exact: true })).toBeVisible();
    await row.getByRole("button", { name: "详情", exact: true }).click();
    await expect(page.locator(".vm-header")).toContainText("192.0.2.10");
    await expect(page.getByRole("button", { name: "Shell", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "文件", exact: true })).toHaveCount(0);
    const details = page.locator(".info-panel").filter({ has: page.getByRole("heading", { name: "VM 基本信息", exact: true }) });
    await expect(details.getByText("IP", { exact: true }).locator("..").locator("dd")).toHaveText("192.0.2.10");
    await page.getByRole("button", { name: "服务与动作", exact: true }).click();
    await expect(page.locator(".vm-header")).toContainText("192.0.2.10");
    expect(state.unexpected).toEqual([]);
  });
}

test("a VM without an IP displays the unconfigured state", async ({ page }) => {
  await loadVmFixture(page, { ip: "", readOnly: false });
  await page.goto("/");
  const row = page.getByRole("row").filter({ has: page.getByRole("button", { name: "FixtureVM", exact: true }) });
  await expect(row.getByRole("cell", { name: "未配置 IP", exact: true })).toBeVisible();
  await row.getByRole("button", { name: "详情", exact: true }).click();
  await expect(page.locator(".vm-header")).toContainText("未配置 IP");
});

const { test, expect } = require("@playwright/test");
const { installOssFixture } = require("./oss-fixture.cjs");

test.beforeEach(async ({ browser, headless }, testInfo) => {
  testInfo.annotations.push({ type: "browser-version", description: browser.version() });
  testInfo.annotations.push({ type: "headless", description: String(headless) });
});

async function openSite(page) {
  await page.goto("/");
  await page.locator(".tree-tag-header").filter({ hasText: "Fixture" }).click();
  await page.locator(".tree-site-main").filter({ hasText: "FixtureSite" }).click();
}

async function openOss(page) {
  await openSite(page);
  await page.getByRole("button", { name: "OSS 管理", exact: true }).click();
  await expect(page.getByLabel("OSS 实例", { exact: true })).toHaveValue("primary");
}

async function connect(page) {
  await page.getByRole("button", { name: "连接 / 刷新 Bucket", exact: true }).click();
  await page.getByLabel("Bucket", { exact: true }).selectOption("fixture-bucket");
  await expect(page.getByRole("button", { name: "下载 fixture.txt", exact: true })).toBeVisible();
}

async function confirm(page) {
  await page.getByRole("dialog").getByRole("button", { name: /^(确定|确认执行)$/ }).click();
}

test("no independent OSS grant hides entry and makes no OSS requests", async ({ page }) => {
  const state = await installOssFixture(page, { access: false });
  await openSite(page);
  await expect(page.getByRole("button", { name: "OSS 管理", exact: true })).toHaveCount(0);
  expect(state.requests.filter((item) => item.pathname.startsWith("/api/oss/"))).toEqual([]);
  expect(state.unexpected).toEqual([]);
});

test("OSS read-only browses and downloads but has no mutation controls", async ({ page }) => {
  const state = await installOssFixture(page, { readOnly: true });
  await openOss(page);
  await connect(page);
  await expect(page.getByText("OSS 只读：仅可浏览和下载，不能上传、删除或修改。")).toBeVisible();
  await expect(page.getByRole("button", { name: "上传 / 替换", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "删除 fixture.txt", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "创建 Bucket", exact: true })).toHaveCount(0);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "下载 fixture.txt", exact: true }).click();
  expect((await download).suggestedFilename()).toBe("fixture.txt");
  await page.getByRole("button", { name: "断开连接", exact: true }).click();
  expect(state.disconnected).toEqual(["primary"]);
  expect(state.requests.filter((item) => ["PUT", "DELETE"].includes(item.method))).toEqual([]);
  expect(state.unexpected).toEqual([]);
});

test("full OSS access uploads, replaces, deletes objects and creates and deletes buckets", async ({ page }) => {
  const state = await installOssFixture(page);
  await openOss(page);
  await connect(page);
  await page.getByLabel("上传文件", { exact: true }).setInputFiles({
    name: "new.txt", mimeType: "text/plain", buffer: Buffer.from("new fixture"),
  });
  await page.getByRole("button", { name: "上传 / 替换", exact: true }).click();
  await confirm(page);
  await expect(page.getByRole("button", { name: "下载 new.txt", exact: true })).toBeVisible();
  expect(state.objects["new.txt"]).toBe("new fixture");
  await page.getByLabel("上传文件", { exact: true }).setInputFiles({
    name: "new.txt", mimeType: "text/plain", buffer: Buffer.from("replacement fixture"),
  });
  await page.getByRole("button", { name: "上传 / 替换", exact: true }).click();
  await confirm(page);
  await expect(page.getByRole("status")).toContainText("上传成功");
  expect(state.objects["new.txt"]).toBe("replacement fixture");
  await page.getByRole("button", { name: "删除 new.txt", exact: true }).click();
  await confirm(page);
  await expect(page.getByRole("button", { name: "下载 new.txt", exact: true })).toHaveCount(0);
  await page.getByLabel("新 Bucket 名称", { exact: true }).fill("new-bucket");
  await page.getByRole("button", { name: "创建 Bucket", exact: true }).click();
  await expect(page.getByLabel("Bucket", { exact: true }).locator("option", { hasText: "new-bucket" })).toHaveCount(1);
  await page.getByLabel("Bucket", { exact: true }).selectOption("new-bucket");
  await page.getByRole("button", { name: "删除 Bucket", exact: true }).click();
  await confirm(page);
  await expect(page.getByLabel("Bucket", { exact: true }).locator("option", { hasText: "new-bucket" })).toHaveCount(0);
  expect(state.unexpected).toEqual([]);
});

test("two user contexts and multiple instances disconnect independently", async ({ browser }) => {
  const contexts = await Promise.all([browser.newContext(), browser.newContext()]);
  try {
    const [pageA, pageB] = await Promise.all(contexts.map((context) => context.newPage()));
    const [stateA, stateB] = await Promise.all([installOssFixture(pageA), installOssFixture(pageB)]);
    await Promise.all([openOss(pageA), openOss(pageB)]);
    await Promise.all([connect(pageA), connect(pageB)]);
    await pageA.getByLabel("OSS 实例", { exact: true }).selectOption("backup");
    await expect(pageA.getByLabel("OSS 实例", { exact: true })).toHaveValue("backup");
    expect(stateA.disconnected).toEqual(["primary"]);
    await expect(pageB.getByRole("button", { name: "下载 fixture.txt", exact: true })).toBeVisible();
    expect(stateB.disconnected).toEqual([]);
    await pageA.getByRole("button", { name: "连接 / 刷新 Bucket", exact: true }).click();
    await expect(pageA.getByRole("status")).toContainText("已连接");
    expect(stateA.requests.some((request) => request.pathname === "/api/oss/FixtureSite/backup/buckets")).toBe(true);
    expect(stateA.unexpected).toEqual([]);
    expect(stateB.unexpected).toEqual([]);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test("developer creates edits and removes an instance without displaying stored credentials", async ({ page }) => {
  const state = await installOssFixture(page, { admin: true });
  await openOss(page);
  await page.getByRole("button", { name: "添加 OSS 实例", exact: true }).click();
  await page.getByLabel("实例名称", { exact: true }).fill("third");
  await page.getByLabel("Endpoint", { exact: true }).fill("https://third.example.invalid");
  await page.getByLabel("Access Key", { exact: true }).fill("synthetic-access");
  await page.getByLabel("Secret Key", { exact: true }).fill("synthetic-secret");
  await page.getByRole("button", { name: "保存实例", exact: true }).click();
  await expect(page.getByLabel("OSS 实例", { exact: true })).toHaveValue("third");
  await page.getByRole("button", { name: "编辑实例", exact: true }).click();
  await expect(page.getByLabel("Secret Key", { exact: true })).toHaveValue("");
  await page.getByLabel("Region", { exact: true }).fill("changed");
  await page.getByRole("button", { name: "保存实例", exact: true }).click();
  await expect(page.getByText("https://third.example.invalid · changed", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "删除实例配置", exact: true }).click();
  await confirm(page);
  await expect(page.getByLabel("OSS 实例", { exact: true }).locator("option", { hasText: "third" })).toHaveCount(0);
  expect(state.instances.third).toBeUndefined();
  expect(state.unexpected).toEqual([]);
});

test("provider connection errors are visible and controls recover", async ({ page }) => {
  const state = await installOssFixture(page, { failConnection: true });
  await openOss(page);
  await page.getByRole("button", { name: "连接 / 刷新 Bucket", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Fixture connection failed");
  await expect(page.getByRole("button", { name: "连接 / 刷新 Bucket", exact: true })).toBeEnabled();
  await expect(page.getByRole("button", { name: "断开连接", exact: true })).toBeDisabled();
  expect(state.unexpected).toEqual([]);
});

test("permission groups persist the two independent OSS switches", async ({ page }) => {
  const state = await installOssFixture(page, { admin: true });
  await page.goto("/");
  await page.getByRole("button", { name: "Users & Permissions", exact: true }).click();
  await page.getByRole("button", { name: "Permission Groups", exact: true }).click();
  const form = page.locator(".compact-form-panel");
  await form.getByLabel("Group Name", { exact: true }).fill("OSS readers");
  await form.getByLabel("All Sites", { exact: true }).check();
  await expect(form.getByLabel("OSS Read-only", { exact: true })).toBeDisabled();
  await form.getByLabel("OSS Access", { exact: true }).check();
  await form.getByLabel("OSS Read-only", { exact: true }).check();
  await form.getByRole("button", { name: "Create Permission Group", exact: true }).click();
  await expect(page.getByText("Permission group created.", { exact: true })).toBeVisible();
  expect(state.createdGroup).toMatchObject({
    allow_oss_access: true, oss_read_only: true, allow_remote_access: false, allow_file_access: false,
  });
  expect(state.unexpected).toEqual([]);
});

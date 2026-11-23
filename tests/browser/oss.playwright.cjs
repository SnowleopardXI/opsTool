const { test, expect } = require("@playwright/test");
const { mkdir, writeFile } = require("node:fs/promises");
const path = require("node:path");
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
  const popupPromise = page.waitForEvent("popup");
  await page.getByRole("button", { name: "OSS 管理", exact: true }).click();
  const popup = await popupPromise;
  await expect(popup.getByLabel("OSS 实例", { exact: true })).toHaveValue("primary");
  return popup;
}

async function connect(page) {
  await page.getByRole("button", { name: "连接 / 刷新", exact: true }).click();
  await expect(page.getByRole("button", { name: "下载 fixture.txt", exact: true })).toBeVisible();
}

async function confirm(page) {
  await page.getByRole("dialog").getByRole("button", { name: /^(确定|确认执行)$/ }).click();
}

async function chooseFolder(page, folder) {
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "上传文件夹", exact: true }).click();
  await (await chooser).setFiles(folder);
}

test("no independent OSS grant hides entry and makes no OSS requests", async ({ page }) => {
  const state = await installOssFixture(page, { access: false });
  await openSite(page);
  await expect(page.getByRole("button", { name: "OSS 管理", exact: true })).toHaveCount(0);
  expect(state.requests.filter((item) => item.pathname.startsWith("/api/oss/"))).toEqual([]);
  expect(state.unexpected).toEqual([]);
});

test("OSS read-only browses and downloads but has no mutation controls", async ({ page: mainPage }) => {
  const state = await installOssFixture(mainPage, { readOnly: true });
  const page = await openOss(mainPage);
  await connect(page);
  await expect(page.getByText("OSS 只读：仅可浏览和下载，不能上传、删除或修改。")).toBeVisible();
  await expect(page.getByRole("button", { name: "上传 / 替换", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "上传文件夹", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "删除 fixture.txt", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "删除所选", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "批量查询", exact: true })).toBeEnabled();
  await expect(page.getByRole("button", { name: "创建 Bucket", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "详情 fixture.txt", exact: true }).click();
  const details = page.getByRole("dialog", { name: "文件详情：fixture.txt", exact: true });
  await expect(details.getByText("text/plain", { exact: true })).toBeVisible();
  await expect(details.getByRole("cell", { name: "fixture user", exact: true })).toBeVisible();
  await expect(mainPage.getByRole("dialog")).toHaveCount(0);
  await details.getByRole("button", { name: "关闭详情", exact: true }).click();
  const download = mainPage.waitForEvent("download");
  await page.getByRole("button", { name: "下载 fixture.txt", exact: true }).click();
  expect((await download).suggestedFilename()).toBe("fixture.txt");
  await page.getByRole("button", { name: "断开连接", exact: true }).click();
  expect(state.disconnected).toEqual(["primary"]);
  expect(state.requests.filter((item) => ["PUT", "DELETE"].includes(item.method))).toEqual([]);
  expect(state.unexpected).toEqual([]);
});

test("bulk query dialog uses the opened path and shows per-item outcomes", async ({ page: mainPage }) => {
  const state = await installOssFixture(mainPage);
  state.objects["reports/a.json"] = "a";
  state.objects["reports/z.JSON"] = "zz";
  const page = await openOss(mainPage);
  await connect(page);
  await page.getByRole("button", { name: "reports/", exact: true }).click();
  await page.getByLabel("路径", { exact: true }).fill("unfinished/path");
  await page.getByRole("button", { name: "批量查询", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "批量查询", exact: true });
  await expect(dialog.getByRole("checkbox", { name: "文件夹仅处理最新 JSON" })).toHaveCount(0);
  await expect(dialog).toContainText("仅检查目录或文件是否存在");
  await dialog.getByLabel("每行一个文件或文件夹").fill("a.json\nmissing");
  await dialog.getByRole("button", { name: "执行批量查询", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByLabel("OSS 实例", { exact: true })).toBeDisabled();
  await expect(page.getByLabel("批量任务", { exact: true })).toContainText("批量查询 · 已完成");
  const results = page.getByRole("dialog", { name: "批量查询结果", exact: true });
  await expect(results).toBeVisible();
  await expect(results.getByRole("table", { name: "批量操作结果" })).toContainText("reports/a.json");
  await expect(results.getByRole("table", { name: "批量操作结果" })).toContainText("NoSuchKey");
  await expect(page.getByLabel("批量任务", { exact: true }).locator("table")).toHaveCount(0);
  expect(state.bulkInputs).toEqual([{
    action: "query", bucket: "fixture-bucket", prefix: "reports/", keys: ["a.json", "missing"], latest_json: false, selection: false,
  }]);
  expect(state.unexpected).toEqual([]);
});

test("bare folder names query the current directory and results reopen without repeating the request", async ({ page: mainPage }, testInfo) => {
  const state = await installOssFixture(mainPage);
  state.objects["reports/readme.txt"] = "no JSON";
  state.objects["empty/"] = "";
  state.objects["other/reports/outside.json"] = "outside";
  const page = await openOss(mainPage);
  await connect(page);
  await page.getByRole("button", { name: "批量查询", exact: true }).click();
  const input = page.getByRole("dialog", { name: "批量查询", exact: true });
  await expect(input).toContainText("无需末尾 /");
  await input.getByLabel("每行一个文件或文件夹").fill("reports\nempty\nfixture.txt\nmissing");
  await input.getByRole("button", { name: "执行批量查询", exact: true }).click();
  const results = page.getByRole("dialog", { name: "批量查询结果", exact: true });
  await expect(results).toBeVisible();
  await expect(results.getByRole("cell", { name: "reports/", exact: true })).toBeVisible();
  await expect(results.getByRole("cell", { name: "empty/", exact: true })).toBeVisible();
  await expect(results).toContainText("存在 3，不存在 1，查询失败 0");
  await expect(results).not.toContainText("readme.txt");
  await expect(results).not.toContainText("outside.json");
  await expect(results.getByRole("columnheader", { name: "大小", exact: true })).toHaveCount(0);
  await expect(results.getByRole("columnheader", { name: "对象数", exact: true })).toHaveCount(0);
  await expect(results.getByRole("columnheader", { name: "类型", exact: true })).toBeVisible();
  for (const width of [1440, 800, 540, 390]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => window.innerWidth)).toBe(width);
    const box = await results.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(await results.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`oss-query-results-${width}.png`) });
  }
  await page.keyboard.press("Escape");
  await expect(results).toHaveCount(0);
  await page.getByRole("button", { name: "刷新任务", exact: true }).click();
  await expect(page.getByRole("button", { name: "刷新任务", exact: true })).toBeEnabled();
  await expect(results).toHaveCount(0);
  await page.getByRole("button", { name: "查看查询结果", exact: true }).click();
  await expect(results).toBeVisible();
  await expect(results).toContainText("NoSuchKey");
  await results.getByRole("button", { name: "关闭查询结果", exact: true }).click();
  expect(state.bulkInputs).toHaveLength(1);
  expect(state.bulkInputs[0].keys).toEqual(["reports", "empty", "fixture.txt", "missing"]);
});

test("existence query errors are not mislabeled as missing targets", async ({ page: mainPage }) => {
  const state = await installOssFixture(mainPage);
  await mainPage.route("**/jobs/fixture-batch", (route) => route.fulfill({
    contentType: "application/json", body: JSON.stringify({
      ...state.bulkJob, state: "completed", current: 1, failed: 1,
      results: [{ input: "denied", key: "denied", status: "failed", exists: null, kind: null,
        message: "Object storage request failed (AccessDenied).", objects: 0, bytes: 0 }],
    }),
  }));
  const page = await openOss(mainPage);
  await connect(page);
  await page.getByRole("button", { name: "批量查询", exact: true }).click();
  const input = page.getByRole("dialog", { name: "批量查询", exact: true });
  await input.getByLabel("每行一个文件或文件夹").fill("denied");
  await input.getByRole("button", { name: "执行批量查询", exact: true }).click();
  const results = page.getByRole("dialog", { name: "批量查询结果", exact: true });
  await expect(results).toContainText("存在 0，不存在 0，查询失败 1");
  await expect(results).toContainText("AccessDenied");
  await expect(results.getByRole("cell", { name: "查询失败", exact: true })).toBeVisible();
  await expect(results.getByRole("cell", { name: "不存在", exact: true })).toHaveCount(0);
  expect(state.bulkInputs[0].latest_json).toBe(false);
  await results.getByRole("button", { name: "关闭查询结果", exact: true }).click();
});

test("query cancellation opens a stopped results dialog rather than implying success", async ({ page: mainPage }) => {
  const state = await installOssFixture(mainPage);
  state.holdJobs = true;
  const page = await openOss(mainPage);
  await connect(page);
  await page.getByRole("button", { name: "批量查询", exact: true }).click();
  const input = page.getByRole("dialog", { name: "批量查询", exact: true });
  await input.getByLabel("每行一个文件或文件夹").fill("fixture.txt");
  await input.getByRole("button", { name: "执行批量查询", exact: true }).click();
  await page.getByRole("button", { name: "停止任务", exact: true }).click();
  const results = page.getByRole("dialog", { name: "批量查询结果", exact: true });
  await expect(results).toBeVisible();
  await expect(results.getByRole("heading")).toHaveText("批量查询结果 · 已停止");
  await expect(results.getByRole("status")).toContainText("仅显示停止前得到的结果");
  await expect(results).toContainText("暂无查询结果");
  await results.getByRole("button", { name: "关闭查询结果", exact: true }).click();
});

test("selected files and folders download as ZIP and delete only after confirmation", async ({ page: mainPage }) => {
  const state = await installOssFixture(mainPage);
  state.objects["reports/a.json"] = "a";
  state.objects["keep.txt"] = "keep";
  const page = await openOss(mainPage);
  await connect(page);
  await page.getByRole("checkbox", { name: "选择 fixture.txt", exact: true }).check();
  await page.getByRole("checkbox", { name: "选择 reports/", exact: true }).check();
  await page.getByRole("button", { name: "下载所选 ZIP", exact: true }).click();
  await expect(page.getByRole("button", { name: "保存下载 ZIP", exact: true })).toBeVisible();
  expect(state.bulkInputs[0].keys).toEqual(["fixture.txt", "reports/"]);
  expect(state.bulkInputs[0].selection).toBe(true);
  const downloaded = mainPage.waitForEvent("download");
  await page.getByRole("button", { name: "保存下载 ZIP", exact: true }).click();
  expect((await downloaded).suggestedFilename()).toBe("batch-download.zip");
  await page.getByRole("button", { name: "删除所选", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "取消", exact: true }).click();
  expect(state.bulkInputs).toHaveLength(1);
  await page.getByRole("button", { name: "删除所选", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("递归删除");
  await confirm(page);
  await expect(page.getByLabel("批量任务", { exact: true })).toContainText("批量删除 · 已完成");
  await expect(page.getByRole("button", { name: "下载 fixture.txt", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "reports/", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "下载 keep.txt", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "删除所选", exact: true })).toBeDisabled();
  expect(state.objects).toEqual({ "keep.txt": "keep" });
  expect(state.unexpected).toEqual([]);
});

test("bulk tasks stop without a partial download and selection clears on navigation", async ({ page: mainPage }) => {
  const state = await installOssFixture(mainPage);
  state.objects["reports/a.json"] = "a";
  const page = await openOss(mainPage);
  await connect(page);
  await page.getByRole("checkbox", { name: "全选当前页", exact: true }).check();
  await page.getByRole("button", { name: "reports/", exact: true }).click();
  await expect(page.getByRole("button", { name: "下载所选 ZIP", exact: true })).toBeDisabled();
  state.holdJobs = true;
  await page.getByRole("button", { name: "批量下载", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "批量下载", exact: true });
  await dialog.getByLabel("每行一个文件或文件夹").fill("a.json");
  await expect(dialog.getByRole("checkbox", { name: "文件夹仅处理最新 JSON" })).toBeChecked();
  await dialog.getByRole("checkbox", { name: "文件夹仅处理最新 JSON" }).uncheck();
  await dialog.getByRole("button", { name: "执行批量下载", exact: true }).click();
  await expect(page.getByLabel("批量任务", { exact: true })).toContainText("执行中");
  await page.getByRole("button", { name: "停止任务", exact: true }).click();
  await expect(page.getByLabel("批量任务", { exact: true })).toContainText("已停止");
  await expect(page.getByRole("button", { name: "保存下载 ZIP", exact: true })).toHaveCount(0);
  await expect(page.getByLabel("OSS 实例", { exact: true })).toBeEnabled();
  expect(state.bulkInputs[0].latest_json).toBe(false);
  expect(state.unexpected).toEqual([]);
});

test("batch start errors remain inside the dialog and results survive workspace reopening", async ({ page: mainPage }) => {
  const state = await installOssFixture(mainPage, { readOnly: true });
  const page = await openOss(mainPage);
  await connect(page);
  await mainPage.route("**/batch/query", (route) => route.fulfill({
    status: 409, contentType: "application/json", body: JSON.stringify({ detail: "Fixture task capacity reached" }),
  }));
  await page.getByRole("button", { name: "批量查询", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "批量查询", exact: true });
  await dialog.getByLabel("每行一个文件或文件夹").fill("fixture.txt");
  await dialog.getByRole("button", { name: "执行批量查询", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("Fixture task capacity reached");
  await expect(dialog.getByLabel("每行一个文件或文件夹")).toHaveValue("fixture.txt");
  await mainPage.unroute("**/batch/query");
  await dialog.getByRole("button", { name: "执行批量查询", exact: true }).click();
  await expect(page.getByLabel("批量任务", { exact: true })).toContainText("批量查询 · 已完成");
  const id = state.bulkJob.id;
  await page.close();
  const popupPromise = mainPage.waitForEvent("popup");
  await mainPage.getByRole("button", { name: "OSS 管理", exact: true }).click();
  const reopened = await popupPromise;
  await reopened.getByRole("button", { name: "连接 / 刷新", exact: true }).click();
  await expect(reopened.getByRole("dialog", { name: "批量查询结果", exact: true })).toBeVisible();
  await expect(reopened.getByLabel("批量任务", { exact: true })).toContainText("批量查询 · 已完成");
  expect(state.bulkJob.id).toBe(id);
});

test("manual task refresh resumes polling after a visible status request failure", async ({ page: mainPage }) => {
  const state = await installOssFixture(mainPage);
  const page = await openOss(mainPage);
  await connect(page);
  await mainPage.route("**/jobs/fixture-batch", (route) => route.fulfill({
    status: 502, contentType: "application/json", body: JSON.stringify({ detail: "Fixture task status failed" }),
  }));
  await page.getByRole("checkbox", { name: "选择 fixture.txt", exact: true }).check();
  await page.getByRole("button", { name: "下载所选 ZIP", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Fixture task status failed");
  await mainPage.unroute("**/jobs/fixture-batch");
  await page.getByRole("button", { name: "刷新任务", exact: true }).click();
  await expect(page.getByRole("button", { name: "保存下载 ZIP", exact: true })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(state.bulkJob.state).toBe("completed");
});

test("moving to the next object page clears stale bulk selection", async ({ page: mainPage }) => {
  const state = await installOssFixture(mainPage);
  state.objects["next.txt"] = "next";
  await mainPage.route("**/api/oss/FixtureSite/primary/objects?**", (route) => {
    const next = new URL(route.request().url()).searchParams.get("continuation") === "next-page";
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({
      prefixes: next ? ["second/"] : ["first/"], continuation: next ? "" : "next-page",
      objects: [{ key: next ? "next.txt" : "fixture.txt", size: 4, modified_at: "2026-01-01T00:00:00Z" }],
    }) });
  });
  const page = await openOss(mainPage);
  await connect(page);
  await page.getByRole("checkbox", { name: "选择 fixture.txt", exact: true }).check();
  await expect(page.getByRole("button", { name: "下载所选 ZIP", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "下一页", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: "选择 next.txt", exact: true })).not.toBeChecked();
  await expect(page.getByRole("button", { name: "下载所选 ZIP", exact: true })).toBeDisabled();
  const tree = page.getByRole("navigation", { name: "OSS 目录树", exact: true });
  await expect(tree.getByRole("button", { name: "打开目录 first/", exact: true })).toBeVisible();
  await expect(tree.getByRole("button", { name: "打开目录 second/", exact: true })).toBeVisible();
  expect(state.bulkInputs).toEqual([]);
});

test("page size changes reset pagination and selection while navigation retains the size", async ({ page: mainPage }) => {
  await installOssFixture(mainPage);
  const requests = [];
  const keys = ["fixture.txt", ...Array.from({ length: 24 }, (_, index) => `file-${index + 1}.txt`)];
  await mainPage.route("**/api/oss/FixtureSite/primary/objects?**", (route) => {
    const params = new URL(route.request().url()).searchParams;
    requests.push(Object.fromEntries(params));
    const size = Number(params.get("page_size"));
    const offset = Number(params.get("continuation") || 0);
    const prefix = params.get("prefix") || "";
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({
      prefixes: [], continuation: offset + size < keys.length ? String(offset + size) : "",
      objects: keys.slice(offset, offset + size).map((key) => ({
        key: prefix + key, size: 4, modified_at: "2026-01-01T00:00:00Z",
      })),
    }) });
  });
  const page = await openOss(mainPage);
  await connect(page);
  await expect(page.getByRole("combobox", { name: "每页条数", exact: true })).toHaveValue("10");
  await expect(page.getByRole("checkbox", { name: /^选择 / })).toHaveCount(10);
  await page.getByRole("button", { name: "下一页", exact: true }).click();
  await page.getByRole("checkbox", { name: "选择 file-10.txt", exact: true }).check();
  await page.getByRole("combobox", { name: "每页条数", exact: true }).selectOption("20");
  await expect(page.getByRole("checkbox", { name: /^选择 / })).toHaveCount(20);
  await expect(page.getByRole("checkbox", { name: "选择 fixture.txt", exact: true })).not.toBeChecked();
  await expect(page.getByRole("button", { name: "下载所选 ZIP", exact: true })).toBeDisabled();
  expect(requests.at(-1)).toMatchObject({ page_size: "20", continuation: "", prefix: "" });
  await page.getByRole("button", { name: "下一页", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: /^选择 / })).toHaveCount(5);
  expect(requests.at(-1)).toMatchObject({ page_size: "20", continuation: "20" });
  await page.getByLabel("路径", { exact: true }).fill("reports/");
  await page.getByRole("button", { name: "打开 / 刷新对象", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: /^选择 / })).toHaveCount(20);
  await expect(page.getByRole("combobox", { name: "每页条数", exact: true })).toHaveValue("20");
  expect(requests.at(-1)).toMatchObject({ page_size: "20", continuation: "", prefix: "reports/" });
});

test("failed page size changes preserve the loaded page and selection", async ({ page: mainPage }) => {
  await installOssFixture(mainPage);
  await mainPage.route("**/api/oss/FixtureSite/primary/objects?**", (route) => {
    if (new URL(route.request().url()).searchParams.get("page_size") !== "20") return route.fallback();
    return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ detail: "Fixture page size failed" }) });
  });
  const page = await openOss(mainPage);
  await connect(page);
  await page.getByRole("checkbox", { name: "选择 fixture.txt", exact: true }).check();
  await page.getByRole("combobox", { name: "每页条数", exact: true }).selectOption("20");
  await expect(page.getByRole("alert")).toContainText("Fixture page size failed");
  await expect(page.getByRole("combobox", { name: "每页条数", exact: true })).toHaveValue("10");
  await expect(page.getByRole("checkbox", { name: "选择 fixture.txt", exact: true })).toBeChecked();
  await expect(page.getByRole("button", { name: "下载所选 ZIP", exact: true })).toBeEnabled();
});

test("full OSS access operates on files using only the instance configured bucket", async ({ page: mainPage }) => {
  const state = await installOssFixture(mainPage);
  const page = await openOss(mainPage);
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
  await expect(page.getByLabel("Bucket", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "创建 Bucket", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "删除 Bucket", exact: true })).toHaveCount(0);
  expect(state.requests.some((request) => request.pathname.endsWith("/buckets"))).toBe(false);
  expect(state.unexpected).toEqual([]);
});

test("folder upload skips the outer folder and keeps nested keys below the opened prefix", async ({ page: mainPage }, testInfo) => {
  const state = await installOssFixture(mainPage);
  state.objects["reports/root.txt"] = "old";
  state.objects["reports/keep.txt"] = "keep";
  const folder = testInfo.outputPath("project");
  await mkdir(path.join(folder, "nested"), { recursive: true });
  await mkdir(path.join(folder, "empty"));
  await writeFile(path.join(folder, "root.txt"), "new");
  await writeFile(path.join(folder, "nested", "中文 +%.txt"), "nested");
  const page = await openOss(mainPage);
  await connect(page);
  await page.getByRole("button", { name: "reports/", exact: true }).click();
  await expect(page.getByLabel("路径", { exact: true })).toHaveValue("reports/");
  await page.getByLabel("路径", { exact: true }).fill("not-opened/");

  await chooseFolder(page, folder);
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("project");
  await expect(dialog).toContainText("fixture-bucket/reports/");
  await expect(dialog).toContainText("不创建最外层文件夹");
  await expect(dialog).toContainText("覆盖同名对象");
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(state.requests.filter(({ method }) => method === "PUT")).toEqual([]);

  await chooseFolder(page, folder);
  await confirm(page);
  await expect(page.getByText("文件夹上传成功（2 个文件）", { exact: true })).toBeVisible();
  expect(state.requests.filter(({ method }) => method === "PUT").map(({ params }) => params.key).sort()).toEqual([
    "reports/nested/中文 +%.txt", "reports/root.txt",
  ]);
  expect(state.objects["reports/root.txt"]).toBe("new");
  expect(state.objects["reports/nested/中文 +%.txt"]).toBe("nested");
  expect(state.objects["reports/keep.txt"]).toBe("keep");
  await expect(page.getByRole("button", { name: "project/", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "nested/", exact: true }).click();
  await expect(page.getByRole("cell", { name: "中文 +%.txt", exact: true })).toBeVisible();
  expect(state.unexpected).toEqual([]);
});

test("folder upload stops on failure and refreshes files that already reached OSS", async ({ page: mainPage }, testInfo) => {
  const state = await installOssFixture(mainPage, { failUploadAt: 2 });
  const folder = testInfo.outputPath("partial");
  await mkdir(folder, { recursive: true });
  for (const name of ["one.txt", "two.txt", "three.txt"]) await writeFile(path.join(folder, name), name);
  const page = await openOss(mainPage);
  await connect(page);
  await chooseFolder(page, folder);
  await confirm(page);
  await expect(page.getByRole("alert")).toContainText("文件夹上传中止（已上传 1/3 个文件）");
  const uploads = state.requests.filter(({ method }) => method === "PUT");
  expect(uploads).toHaveLength(2);
  await expect(page.getByRole("alert")).toContainText(uploads[1].params.key);
  await expect(page.getByRole("alert")).toContainText("Fixture upload failed");
  expect(uploads.every(({ params }) => !params.key.includes("/"))).toBe(true);
  await expect(page.getByRole("cell", { name: path.basename(uploads[0].params.key), exact: true })).toBeVisible();
  await expect(page.getByRole("cell", { name: path.basename(uploads[1].params.key), exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "上传文件夹", exact: true })).toBeEnabled();
  expect(state.unexpected).toEqual([]);
});

test("two user contexts and multiple instances disconnect independently", async ({ browser }) => {
  const contexts = await Promise.all([browser.newContext(), browser.newContext()]);
  try {
    const [mainA, mainB] = await Promise.all(contexts.map((context) => context.newPage()));
    const [stateA, stateB] = await Promise.all([installOssFixture(mainA), installOssFixture(mainB)]);
    const [pageA, pageB] = await Promise.all([openOss(mainA), openOss(mainB)]);
    await Promise.all([connect(pageA), connect(pageB)]);
    await pageA.getByLabel("OSS 实例", { exact: true }).selectOption("backup");
    await expect(pageA.getByLabel("OSS 实例", { exact: true })).toHaveValue("backup");
    expect(stateA.disconnected).toEqual(["primary"]);
    await expect(pageB.getByRole("button", { name: "下载 fixture.txt", exact: true })).toBeVisible();
    expect(stateB.disconnected).toEqual([]);
    await pageA.getByRole("button", { name: "连接 / 刷新", exact: true }).click();
    await expect(pageA.locator(".oss-connection-state")).toHaveText("已连接");
    expect(stateA.requests.some((request) => request.pathname === "/api/oss/FixtureSite/backup/objects")).toBe(true);
    expect(stateA.unexpected).toEqual([]);
    expect(stateB.unexpected).toEqual([]);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test("developer creates edits and removes an instance without displaying stored credentials", async ({ page: mainPage }) => {
  const state = await installOssFixture(mainPage, { admin: true });
  const page = await openOss(mainPage);
  await page.getByRole("button", { name: "添加 OSS 实例", exact: true }).click();
  await page.getByLabel("实例名称", { exact: true }).fill("third");
  await page.getByLabel("Endpoint", { exact: true }).fill("https://third.example.invalid");
  await page.getByLabel("Bucket", { exact: true }).fill("third-bucket");
  await page.getByLabel("Access Key", { exact: true }).fill("synthetic-access");
  await page.getByLabel("Secret Key", { exact: true }).fill("synthetic-secret");
  await page.getByRole("button", { name: "保存实例", exact: true }).click();
  await expect(page.getByLabel("OSS 实例", { exact: true })).toHaveValue("third");
  await page.getByRole("button", { name: "编辑实例", exact: true }).click();
  await expect(page.getByLabel("Secret Key", { exact: true })).toHaveValue("");
  await page.getByText("高级设置（可选）", { exact: true }).click();
  await page.getByLabel("Region", { exact: true }).fill("changed");
  await page.getByRole("button", { name: "保存实例", exact: true }).click();
  await expect(page.getByText("https://third.example.invalid · third-bucket", { exact: true })).toBeVisible();
  expect(state.instances.third.region).toBe("changed");
  await page.getByRole("button", { name: "删除实例配置", exact: true }).click();
  await confirm(page);
  await expect(page.getByLabel("OSS 实例", { exact: true }).locator("option", { hasText: "third" })).toHaveCount(0);
  expect(state.instances.third).toBeUndefined();
  expect(state.unexpected).toEqual([]);
});

test("provider connection errors are visible and controls recover", async ({ page: mainPage }) => {
  const state = await installOssFixture(mainPage, { failConnection: true });
  const page = await openOss(mainPage);
  await page.getByRole("button", { name: "连接 / 刷新", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Fixture connection failed");
  await expect(page.getByRole("button", { name: "连接 / 刷新", exact: true })).toBeEnabled();
  await expect(page.getByRole("button", { name: "断开连接", exact: true })).toBeDisabled();
  expect(state.unexpected).toEqual([]);
});

test("OSS reuses its virtual tab without moving the site and closes independently of terminal tabs", async ({ page }) => {
  const state = await installOssFixture(page);
  await openSite(page);
  const originalVmPanel = await page.locator(".site-vm-panel").boundingBox();
  const popupPromise = page.waitForEvent("popup");
  await page.getByRole("button", { name: "OSS 管理", exact: true }).click();
  const popup = await popupPromise;
  await expect(popup.getByLabel("OSS 实例", { exact: true })).toHaveValue("primary");
  await connect(popup);
  expect(await page.locator(".site-vm-panel").boundingBox()).toEqual(originalVmPanel);
  await expect(page.getByLabel("OSS 管理", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "OSS 管理", exact: true }).click();
  await expect(popup.locator(".console-tab")).toHaveCount(1);
  expect(page.context().pages()).toHaveLength(2);
  await expect(popup.getByRole("button", { name: "下载 fixture.txt", exact: true })).toBeVisible();
  await page.evaluate(async () => {
    const workspace = await import("/web-v2/src/consoleWorkspace.ts");
    workspace.openConsoleSession({ key: "fixture-shell", title: "Fixture Shell", context: "Fixture" });
  });
  await expect(popup.locator(".console-tab")).toHaveCount(2);
  await popup.locator(".console-tab-main").filter({ hasText: "MinIO / OSS" }).click();
  await expect(popup.getByRole("button", { name: "下载 fixture.txt", exact: true })).toBeVisible();
  await popup.getByTitle("Close FixtureSite / MinIO / OSS", { exact: true }).click();
  await expect.poll(() => state.disconnected).toEqual(["primary"]);
  await expect(popup.locator(".console-tab")).toHaveCount(1);
  await expect(popup.locator(".session-panel .xterm")).toBeVisible();
  expect(state.unexpected).toEqual([]);
  await popup.getByTitle("Close Fixture Shell", { exact: true }).click();
});

test("closing the workspace releases OSS and reopening starts with a fresh tab", async ({ page }) => {
  const state = await installOssFixture(page);
  const popup = await openOss(page);
  await connect(popup);
  await popup.close();
  await expect.poll(() => state.disconnected).toEqual(["primary"]);
  const nextPopupPromise = page.waitForEvent("popup");
  await page.getByRole("button", { name: "OSS 管理", exact: true }).click();
  const nextPopup = await nextPopupPromise;
  await expect(nextPopup.getByLabel("OSS 实例", { exact: true })).toHaveValue("primary");
  await expect(nextPopup.locator(".console-tab")).toHaveCount(1);
  await expect(nextPopup.getByRole("button", { name: "断开连接", exact: true })).toBeDisabled();
  expect(state.unexpected).toEqual([]);
});

test("nested names stay short while path navigation and object operations retain the complete key", async ({ page: mainPage }) => {
  const state = await installOssFixture(mainPage);
  const directory = "dga/PlugIns/WhatCableWidget.appex/Contents/";
  const key = `${directory}Info.plist`;
  state.objects[key] = "fixture plist";
  state.objects["dga/models/hyperparameter_search_results.csv"] = "fixture results";
  const page = await openOss(mainPage);
  await connect(page);
  await page.getByRole("button", { name: "dga/", exact: true }).click();
  await expect(page.getByLabel("路径", { exact: true })).toHaveValue("dga/");
  await expect(page.getByRole("button", { name: "PlugIns/", exact: true })).toBeVisible();
  await page.getByLabel("路径", { exact: true }).fill("dga/models/");
  await page.getByLabel("路径", { exact: true }).press("Enter");
  await expect(page.getByRole("cell", { name: "hyperparameter_search_results.csv", exact: true })).toBeVisible();
  await expect(page.getByRole("cell", { name: "dga/models/hyperparameter_search_results.csv", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "下载 hyperparameter_search_results.csv", exact: true })).toHaveText("下载");
  await page.getByLabel("路径", { exact: true }).fill(directory.slice(0, -1));
  await page.getByLabel("路径", { exact: true }).press("Enter");
  await expect(page.getByLabel("路径", { exact: true })).toHaveValue(directory);
  await expect(page.getByRole("cell", { name: "Info.plist", exact: true })).toBeVisible();
  await expect(page.getByRole("cell", { name: key, exact: true })).toHaveCount(0);
  const download = mainPage.waitForEvent("download");
  await page.getByRole("button", { name: "下载 Info.plist", exact: true }).click();
  expect((await download).suggestedFilename()).toBe("Info.plist");
  expect(state.requests.find((request) => request.pathname.endsWith("/download")).params.key).toBe(key);
  await page.getByLabel("路径", { exact: true }).fill("not-opened/");
  await page.getByLabel("上传文件", { exact: true }).setInputFiles({
    name: "new.plist", mimeType: "text/plain", buffer: Buffer.from("new plist"),
  });
  await expect(page.getByLabel("文件名", { exact: true })).toHaveValue("new.plist");
  await page.getByRole("button", { name: "上传 / 替换", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText(`${directory}new.plist`);
  await confirm(page);
  await expect(page.getByRole("button", { name: "下载 new.plist", exact: true })).toBeVisible();
  expect(state.objects[`${directory}new.plist`]).toBe("new plist");
  expect(state.objects["not-opened/new.plist"]).toBeUndefined();
  await page.getByRole("button", { name: "删除 Info.plist", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText(key);
  await confirm(page);
  await expect(page.getByRole("cell", { name: "Info.plist", exact: true })).toHaveCount(0);
  expect(state.objects[key]).toBeUndefined();
  await page.getByRole("button", { name: "上一级", exact: true }).click();
  await expect(page.getByLabel("路径", { exact: true })).toHaveValue("dga/PlugIns/WhatCableWidget.appex/");
  await expect(page.getByRole("button", { name: "Contents/", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "根目录", exact: true }).click();
  await expect(page.getByLabel("路径", { exact: true })).toHaveValue("");
  expect(state.unexpected).toEqual([]);
});

test("OSS directory tree follows navigation, supports collapse, and resets with the connection", async ({ page: mainPage }) => {
  const state = await installOssFixture(mainPage);
  state.objects["reports/nested/a.txt"] = "a";
  state.objects["reports/b.txt"] = "b";
  const page = await openOss(mainPage);
  await connect(page);
  const tree = page.getByRole("navigation", { name: "OSS 目录树", exact: true });
  const files = page.getByRole("region", { name: "OSS 文件列表", exact: true });
  const folder = tree.getByRole("button", { name: "打开目录 reports/", exact: true });
  await folder.click();
  await expect(folder).toHaveAttribute("aria-current", "location");
  await expect(files.getByRole("cell", { name: "b.txt", exact: true })).toBeVisible();
  const nested = tree.getByRole("button", { name: "打开目录 reports/nested/", exact: true });
  await tree.getByRole("button", { name: "折叠目录 reports/", exact: true }).click();
  await expect(nested).toHaveCount(0);
  await tree.getByRole("button", { name: "展开目录 reports/", exact: true }).click();
  await nested.click();
  await expect(nested).toHaveAttribute("aria-current", "location");
  await expect(files.getByLabel("路径", { exact: true })).toHaveValue("reports/nested/");
  await expect(files.getByRole("cell", { name: "a.txt", exact: true })).toBeVisible();
  const root = tree.getByRole("button", { name: "Bucket 根目录", exact: true });
  await root.click();
  await expect(root).toHaveAttribute("aria-current", "location");
  await expect(nested).toBeVisible();
  await tree.getByRole("button", { name: "折叠目录 reports/", exact: true }).click();
  await files.getByLabel("路径", { exact: true }).fill("reports/nested");
  await files.getByRole("button", { name: "打开 / 刷新对象", exact: true }).click();
  await expect(nested).toHaveAttribute("aria-current", "location");
  await page.getByRole("button", { name: "断开连接", exact: true }).click();
  await expect(tree).toHaveCount(0);
  await connect(page);
  await expect(folder).toBeVisible();
  await expect(nested).toHaveCount(0);
  expect(state.unexpected).toEqual([]);
});

test("OSS directory pane fills the remaining height and scrolls without covering the footer", async ({ page: mainPage }) => {
  const state = await installOssFixture(mainPage);
  for (let index = 1; index <= 40; index++) {
    state.objects[`dir-${index}/file.txt`] = "fixture";
  }
  const page = await openOss(mainPage);
  await connect(page);
  const tree = page.getByRole("navigation", { name: "OSS 目录树", exact: true });
  const footer = tree.getByText("目录随右侧对象列表分页加载");
  const lastDirectory = tree.getByRole("button", { name: "打开目录 dir-40/", exact: true });
  const files = page.getByRole("region", { name: "OSS 文件列表", exact: true });

  for (const height of [900, 600]) {
    await page.setViewportSize({ width: 1440, height });
    const treeBounds = await tree.boundingBox();
    const filesBounds = await files.boundingBox();
    const footerBounds = await footer.boundingBox();
    expect(height - (treeBounds.y + treeBounds.height)).toBeLessThan(24);
    expect(treeBounds.y + treeBounds.height).toBeCloseTo(filesBounds.y + filesBounds.height, 0);
    expect(treeBounds.y + treeBounds.height - (footerBounds.y + footerBounds.height)).toBeLessThan(3);
    await lastDirectory.scrollIntoViewIfNeeded();
    await expect(lastDirectory).toBeInViewport({ ratio: 1 });
    await expect(footer).toBeInViewport({ ratio: 1 });
    expect((await lastDirectory.boundingBox()).y + (await lastDirectory.boundingBox()).height)
      .toBeLessThanOrEqual((await footer.boundingBox()).y);
    const scroll = tree.locator(".file-tree-scroll");
    const treeScrollTop = await scroll.evaluate((element) => element.scrollTop);
    expect(treeScrollTop).toBeGreaterThan(0);
    expect(await files.evaluate((element) => element.scrollTop)).toBe(0);
    await files.getByRole("button", { name: "dir-40/", exact: true }).scrollIntoViewIfNeeded();
    expect(await files.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    expect(await scroll.evaluate((element) => element.scrollTop)).toBe(treeScrollTop);
    await files.evaluate((element) => { element.scrollTop = 0; });
  }
});

test("management controls reflow and the path field stays wide", async ({ page: mainPage }, testInfo) => {
  const state = await installOssFixture(mainPage, { admin: true });
  const page = await openOss(mainPage);
  await connect(page);
  const connectionPanel = page.getByRole("region", { name: "连接与实例", exact: true });
  await expect(connectionPanel.locator("select")).toHaveCount(1);
  await expect(connectionPanel.getByLabel("路径", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("form", { name: "路径导航", exact: true })).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 600 });
  await expect(page.getByRole("row").filter({ hasText: "fixture.txt" })).toBeInViewport({ ratio: 1 });
  for (const width of [1440, 800, 540, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    expect(await page.evaluate(() => window.innerWidth)).toBe(width);
    const path = await page.getByLabel("路径", { exact: true }).boundingBox();
    expect(path.width).toBeGreaterThan(width === 1440 ? 800 : width - 150);
    const tree = await page.getByRole("navigation", { name: "OSS 目录树", exact: true }).boundingBox();
    const files = await page.getByRole("region", { name: "OSS 文件列表", exact: true }).boundingBox();
    if (width === 1440) expect(tree.x + tree.width).toBeLessThan(files.x);
    else expect(tree.y + tree.height).toBeLessThan(files.y);
    for (const selector of [".oss-connection-toolbar", ".oss-path-toolbar", ".oss-upload-toolbar"]) {
      const contained = await page.locator(selector).evaluateAll((elements) => elements.every((element) => {
        const outer = element.getBoundingClientRect();
        return [...element.children].every((child) => {
          const inner = child.getBoundingClientRect();
          return inner.left >= outer.left - 1 && inner.right <= outer.right + 1;
        });
      }));
      expect(contained, `${selector} at ${width}px`).toBe(true);
    }
    await page.screenshot({ path: testInfo.outputPath(`oss-layout-${width}.png`), fullPage: true });
    await page.getByRole("button", { name: "编辑实例", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "编辑 OSS 实例", exact: true });
    await expect(editor).toBeVisible();
    await expect(editor.getByLabel("Bucket", { exact: true })).toHaveValue("fixture-bucket");
    expect(await editor.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.keyboard.press("Escape");
    await expect(editor).toHaveCount(0);
    await page.getByRole("button", { name: "批量查询", exact: true }).click();
    const batch = page.getByRole("dialog", { name: "批量查询", exact: true });
    await expect(batch).toBeVisible();
    expect(await batch.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    const box = await batch.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    await page.screenshot({ path: testInfo.outputPath(`oss-batch-dialog-${width}.png`) });
    await batch.getByRole("button", { name: "取消", exact: true }).click();
  }
  expect(state.unexpected).toEqual([]);
});

test("legacy instances without a bucket require configuration rather than discovering buckets", async ({ page: mainPage }) => {
  const state = await installOssFixture(mainPage);
  state.instances.primary.bucket = "";
  const page = await openOss(mainPage);
  await page.getByRole("button", { name: "连接 / 刷新", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("请先在编辑实例中配置 Bucket");
  expect(state.requests.some((request) => request.pathname.endsWith("/buckets") || request.pathname.endsWith("/objects"))).toBe(false);
  await expect(page.getByRole("button", { name: "断开连接", exact: true })).toBeDisabled();
});

test("instance edits keep errors inside the dialog and cancellation does not change configuration", async ({ page: mainPage }) => {
  const state = await installOssFixture(mainPage, { admin: true });
  const page = await openOss(mainPage);
  await mainPage.route("**/api/configs/FixtureSite/oss/primary", (route) => route.fulfill({
    status: 400, contentType: "application/json", body: JSON.stringify({ detail: "Fixture save rejected" }),
  }));
  await page.getByRole("button", { name: "编辑实例", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "编辑 OSS 实例", exact: true });
  await editor.getByLabel("Bucket", { exact: true }).fill("edited-bucket");
  await editor.getByRole("button", { name: "保存实例", exact: true }).click();
  await expect(editor.getByRole("alert")).toContainText("Fixture save rejected");
  await expect(editor.getByLabel("Bucket", { exact: true })).toHaveValue("edited-bucket");
  await editor.getByRole("button", { name: "取消编辑", exact: true }).click();
  await expect(editor).toHaveCount(0);
  expect(state.instances.primary.bucket).toBe("fixture-bucket");
  await connect(page);
  expect(state.requests.find((request) => request.pathname.endsWith("/objects")).params.bucket).toBe("fixture-bucket");
});

test("Connection Debug lists MinIO clients and supports individual and bulk termination", async ({ page }) => {
  const state = await installOssFixture(page, { admin: true });
  await page.goto("/");
  await page.getByRole("button", { name: "Connection Debug", exact: true }).click();
  const panel = page.locator(".debug-table-panel").filter({ has: page.getByRole("heading", { name: "MinIO / OSS Client Pool", exact: true }) });
  await expect(panel.getByText("https://s3.example.invalid", { exact: true })).toBeVisible();
  await expect(panel.getByText("Instance: primary; Bucket: fixture-bucket", { exact: true })).toBeVisible();
  const original = [...state.debugOss];
  await panel.getByRole("button", { name: "Force Terminate", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(panel.getByText("No active OSS connections", { exact: true })).toBeVisible();
  expect(state.debugOss).toEqual([]);
  state.debugOss = original;
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Force Terminate", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Force Terminate All", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(panel.getByText("No active OSS connections", { exact: true })).toBeVisible();
  expect(state.debugOss).toEqual([]);
  expect(state.unexpected).toEqual([]);
});

test("details read the complete object key and display metadata or its absence", async ({ page: mainPage }, testInfo) => {
  const state = await installOssFixture(mainPage);
  const key = "dga/models/a +%?.txt";
  state.objects[key] = "metadata fixture";
  state.metadata[key] = { project: "fixture project", "original-name": "a +%?.txt" };
  const page = await openOss(mainPage);
  await connect(page);
  await page.getByLabel("路径", { exact: true }).fill("dga/models/");
  await page.getByLabel("路径", { exact: true }).press("Enter");
  await page.getByRole("button", { name: "详情 a +%?.txt", exact: true }).click();
  const details = page.getByRole("dialog", { name: "文件详情：a +%?.txt", exact: true });
  await expect(details.getByText(key, { exact: true })).toBeVisible();
  await expect(details.getByRole("cell", { name: "fixture project", exact: true })).toBeVisible();
  await expect(details.getByText('"fixture-etag"', { exact: true })).toBeVisible();
  await expect(details.getByText("max-age=60", { exact: true })).toBeVisible();
  expect(state.requests.find((request) => request.pathname.endsWith("/objects/metadata")).params.key).toBe(key);
  expect(state.requests.some((request) => request.pathname.endsWith("/download"))).toBe(false);
  await page.setViewportSize({ width: 540, height: 900 });
  expect(await details.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("oss-object-metadata.png") });
  await page.keyboard.press("Escape");
  await expect(details).toHaveCount(0);
  state.metadata[key] = {};
  await page.getByRole("button", { name: "详情 a +%?.txt", exact: true }).click();
  await expect(details.getByText("无自定义 Metadata", { exact: true })).toBeVisible();
  await details.getByRole("button", { name: "关闭详情", exact: true }).click();
  expect(state.unexpected).toEqual([]);
});

test("metadata failures show an error instead of an empty details dialog", async ({ page: mainPage }) => {
  const state = await installOssFixture(mainPage, { failMetadata: true });
  const page = await openOss(mainPage);
  await connect(page);
  await page.getByRole("button", { name: "详情 fixture.txt", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Fixture metadata request failed");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "详情 fixture.txt", exact: true })).toBeEnabled();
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

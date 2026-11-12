const { test, expect } = require("@playwright/test");
const { installOssFixture } = require("./oss-fixture.cjs");

async function install(page, options = {}) {
  await installOssFixture(page, { admin: options.admin, readOnly: options.readOnly });
  const { createAnnouncementFixture } = await import("./announcement-fixture.mjs");
  const fixture = createAnnouncementFixture(options);
  await page.route("**/api/announcements**", (route) => {
    const request = route.request();
    const { status, body } = fixture.respond(new URL(request.url()), request.method(), request.postData() ? request.postDataJSON() : undefined);
    return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  return fixture.state;
}

test("login shows ordered Markdown announcements and only acknowledged items stay hidden after reload", async ({ page }) => {
  const state = await install(page);
  await page.goto("/");
  const inbox = page.getByRole("dialog", { name: "未读公告", exact: true });
  await expect(inbox.getByRole("heading", { name: "第一条公告", exact: true })).toBeVisible();
  await expect(inbox.getByRole("heading", { name: "维护计划", exact: true })).toBeVisible();
  await expect(inbox.getByRole("table")).toContainText("23:00");
  await expect(inbox.locator("time")).toHaveAttribute("datetime", "2026-11-12T10:00:00Z");
  await expect(inbox.locator("script, a[href^='javascript:']")).toHaveCount(0);
  expect(await page.evaluate(() => window.announcementInjected)).toBeUndefined();
  await inbox.getByRole("button", { name: "已读，下一条", exact: true }).click();
  await expect(inbox.getByRole("heading", { name: "第二条公告", exact: true })).toBeVisible();
  await page.reload();
  await expect(inbox.getByRole("heading", { name: "第二条公告", exact: true })).toBeVisible();
  await inbox.getByRole("button", { name: "已读，关闭", exact: true }).click();
  await expect(inbox).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button", { name: "公告栏", exact: true })).toBeEnabled();
  await expect(inbox).toHaveCount(0);
  expect(state.requests.filter((request) => request.method === "POST").map((request) => request.path)).toEqual([
    "/api/announcements/1/read", "/api/announcements/2/read",
  ]);
  await page.getByRole("button", { name: "公告栏", exact: true }).click();
  const board = page.getByRole("dialog", { name: "公告栏", exact: true });
  await expect(board.getByRole("article")).toHaveCount(2);
  await expect(board.getByRole("button", { name: "发布公告", exact: true })).toHaveCount(0);
  await expect(board.getByRole("button", { name: /^标记已读/ })).toHaveCount(0);
});

test("deferring or failing acknowledgment does not consume an unread announcement", async ({ page }) => {
  const state = await install(page);
  await page.goto("/");
  const inbox = page.getByRole("dialog", { name: "未读公告", exact: true });
  await inbox.getByRole("button", { name: "稍后阅读", exact: true }).click();
  expect(state.items[0].read_at).toBeNull();
  state.failRead = true;
  await page.reload();
  await inbox.getByRole("button", { name: "已读，下一条", exact: true }).click();
  await expect(inbox.getByRole("alert")).toContainText("Fixture acknowledgment failed");
  await expect(inbox.getByRole("heading", { name: "第一条公告", exact: true })).toBeVisible();
  expect(state.items[0].read_at).toBeNull();
  await inbox.getByRole("button", { name: "已读，下一条", exact: true }).click();
  await expect(inbox.getByRole("heading", { name: "第二条公告", exact: true })).toBeVisible();
});

test("admin publishes with Markdown preview and responsive dialogs", async ({ page }) => {
  const state = await install(page, { admin: true, items: [] });
  await page.goto("/");
  await page.getByRole("button", { name: "公告栏", exact: true }).click();
  const board = page.getByRole("dialog", { name: "公告栏", exact: true });
  await board.getByLabel("公告标题", { exact: true }).fill("发布验证");
  await board.getByLabel("公告内容（Markdown）", { exact: true }).fill("## 预览标题\n\n**重要内容**");
  await board.getByText("Markdown 预览", { exact: true }).click();
  await expect(board.getByRole("heading", { name: "预览标题", exact: true })).toBeVisible();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => ({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio }))).toEqual({ width, height: 900, dpr: 1 });
    const bounds = await board.boundingBox();
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
    expect(await board.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  }
  await board.getByRole("button", { name: "发布公告", exact: true }).click();
  await expect(board.getByRole("status")).toContainText("公告已发布");
  await expect(board.getByRole("article")).toContainText("发布验证");
  await expect(board.getByRole("article").locator("strong")).toHaveText("重要内容");
  expect(state.items[0].read_at).toBeTruthy();
  expect(state.items[0].body).toContain("## 预览标题");
});

test("read-only users can read notices and a failed initial load can be retried", async ({ page }) => {
  const state = await install(page, { readOnly: true });
  state.failList = true;
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText("Fixture announcement load failed");
  state.failList = false;
  await page.getByRole("button", { name: "重试加载公告", exact: true }).click();
  const inbox = page.getByRole("dialog", { name: "未读公告", exact: true });
  await inbox.getByRole("button", { name: "已读，下一条", exact: true }).click();
  await expect(inbox.getByRole("heading", { name: "第二条公告", exact: true })).toBeVisible();
});

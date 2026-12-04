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

test("inbox and board clearly separate titles, reading states, and bodies", async ({ page }) => {
  const state = await install(page);
  await page.goto("/");
  const inbox = page.getByRole("dialog", { name: "未读公告", exact: true });
  const inboxEntry = inbox.getByRole("article");
  await expect(inboxEntry.locator(".announcement-field-label")).toHaveText(["公告标题", "阅读状态", "公告正文"]);
  await expect(inboxEntry.getByRole("heading", { name: "第一条公告", exact: true })).toBeVisible();
  await expect(inboxEntry.locator(".announcement-status")).toHaveText("未读");
  await expect(inboxEntry.getByRole("region", { name: "公告正文" }).getByRole("heading", { name: "维护计划" })).toBeVisible();
  await inbox.getByRole("button", { name: "已读，下一条", exact: true }).click();
  await expect(inboxEntry.getByRole("heading", { name: "第二条公告", exact: true })).toBeVisible();
  await expect(inboxEntry.locator(".announcement-status")).toHaveText("未读");
  await inbox.getByRole("button", { name: "稍后阅读", exact: true }).click();

  await page.getByRole("button", { name: "公告栏（1 未读）", exact: true }).click();
  const board = page.getByRole("dialog", { name: "公告栏", exact: true });
  const first = board.getByRole("article").filter({ hasText: "第一条公告" });
  const second = board.getByRole("article").filter({ hasText: "第二条公告" });
  await expect(first.locator(".announcement-field-label")).toHaveText(["公告标题", "阅读状态", "公告正文"]);
  await expect(first.locator(".announcement-status")).toHaveText("已读");
  await expect(first.getByRole("region", { name: "公告正文" })).toContainText("请提前保存工作。");
  await expect(second.locator(".announcement-status")).toHaveText("未读");
  await expect(second.getByRole("region", { name: "公告正文" })).toContainText("更新完成后请重新登录。");
  await second.getByRole("button", { name: "标记已读：第二条公告", exact: true }).click();
  await expect(second.locator(".announcement-status")).toHaveText("已读");
  await expect(second.getByRole("button", { name: /^标记已读/ })).toHaveCount(0);
  expect(state.items[1].read_at).toBeTruthy();
});

test("announcement markers remain distinct and fit with long content in both themes", async ({ page }) => {
  const items = [
    { id: 1, title: "维护公告".repeat(40), body: "# 正文标题\n\n" + "long-content-".repeat(80), author_name: "Fixture Admin", created_at: "2026-11-12T10:00:00Z", read_at: null },
    { id: 2, title: "已读公告", body: "已读公告正文", author_name: "Fixture Admin", created_at: "2026-11-12T11:00:00Z", read_at: "2026-11-12T12:00:00Z" },
  ];
  await install(page, { items });
  await page.goto("/");
  const inbox = page.getByRole("dialog", { name: "未读公告", exact: true });
  await inbox.getByRole("button", { name: "稍后阅读", exact: true }).click();
  await page.getByRole("button", { name: "公告栏（1 未读）", exact: true }).click();
  const board = page.getByRole("dialog", { name: "公告栏", exact: true });
  const entries = board.getByRole("article");
  await expect(entries).toHaveCount(2);
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await board.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
      const title = await entries.first().locator(".announcement-title").boundingBox();
      const status = await entries.first().locator(".announcement-status").boundingBox();
      expect(title.x + title.width).toBeLessThanOrEqual(status.x);
      await expect(entries.first().getByRole("region", { name: "公告正文" })).toContainText("正文标题");
      const unreadColor = await entries.first().locator(".announcement-status").evaluate((element) => getComputedStyle(element).backgroundColor);
      const readColor = await entries.nth(1).locator(".announcement-status").evaluate((element) => getComputedStyle(element).backgroundColor);
      expect(unreadColor).not.toBe(readColor);
    }
  }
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

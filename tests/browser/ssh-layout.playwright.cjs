const { test, expect } = require("@playwright/test");
const { installOssFixture } = require("./oss-fixture.cjs");

async function openShell(page) {
  await installOssFixture(page, { ssh: true });
  const resizes = [];
  await page.context().routeWebSocket("**/ws/shell/FixtureSite/FixtureVM", (socket) => {
    socket.onMessage((raw) => {
      const message = JSON.parse(raw.toString());
      if (message.type === "resize") resizes.push({ cols: message.cols, rows: message.rows });
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "详情", exact: true }).click();
  await page.getByRole("button", { name: "Shell", exact: true }).click();
  const popupPromise = page.waitForEvent("popup");
  await page.getByRole("button", { name: "在终端标签页打开 Shell" }).click();
  const popup = await popupPromise;
  await expect(popup.locator("[data-session-state]")).toHaveText("Connected");
  await expect.poll(() => resizes.length).toBeGreaterThan(0);
  return { popup, resizes };
}

async function expectTerminalToFit(popup, resizes) {
  const screen = popup.locator(".session-panel:not([hidden]) .xterm-screen");
  await expect.poll(async () => {
    const { cols, rows } = resizes.at(-1);
    return screen.evaluate((node, size) => {
      const bounds = node.getBoundingClientRect();
      const host = node.closest(".xterm").parentElement.getBoundingClientRect();
      const panel = node.closest(".session-panel").getBoundingClientRect();
      // A fitted terminal may leave one partial cell and room for the scrollbar.
      return {
        widthFits: host.right - bounds.right >= -0.5
          && host.right - bounds.right < bounds.width / size.cols + 24,
        heightFits: host.bottom - bounds.bottom >= -0.5
          && host.bottom - bounds.bottom < bounds.height / size.rows + 1,
        fillsPanel: Math.abs(panel.bottom - host.bottom) <= 10,
      };
    }, { cols, rows });
  }).toEqual({ widthFits: true, heightFits: true, fillsPanel: true });
}

test("SSH still fills the workspace when switching back from OSS", async ({ page }) => {
  const { popup, resizes } = await openShell(page);
  const largeViewport = await popup.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  const large = resizes.at(-1);
  await page.getByRole("button", { name: /工作台/ }).click();
  await page.locator(".tree-tag-header").filter({ hasText: "Fixture" }).click();
  await page.locator(".tree-site-main").filter({ hasText: "FixtureSite" }).click();
  await page.getByRole("button", { name: "OSS 管理", exact: true }).click();
  await expect(popup.getByLabel("OSS 实例", { exact: true })).toHaveValue("primary");
  const count = resizes.length;
  await popup.setViewportSize({ width: 780, height: 550 });
  await popup.locator(".console-tab-main").filter({ hasText: "MinIO / OSS" }).click();
  expect(resizes).toHaveLength(count);
  await popup.getByRole("button", { name: /VM Shell/ }).click();
  await expect.poll(() => resizes.at(-1).cols).toBeLessThan(large.cols);
  await expect.poll(() => resizes.at(-1).rows).toBeLessThan(large.rows);
  await expectTerminalToFit(popup, resizes);
  await popup.setViewportSize(largeViewport);
  await expect.poll(() => resizes.at(-1)).toEqual(large);
  await expectTerminalToFit(popup, resizes);
});

test("SSH refits both axes when viewport and pixel ratio change", async ({ page }) => {
  const { popup, resizes } = await openShell(page);
  const initial = await popup.evaluate(() => [innerWidth, innerHeight, devicePixelRatio]);
  const cdp = await page.context().newCDPSession(popup);
  async function setMetrics(width, height, deviceScaleFactor) {
    await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor, mobile: false });
    await expect.poll(() => popup.evaluate(() => [innerWidth, innerHeight, devicePixelRatio]))
      .toEqual([width, height, deviceScaleFactor]);
  }
  const large = resizes.at(-1);
  await setMetrics(800, 530, 1.5);
  await expect.poll(() => resizes.at(-1).cols).toBeLessThan(large.cols);
  await expect.poll(() => resizes.at(-1).rows).toBeLessThan(large.rows);
  await expectTerminalToFit(popup, resizes);
  await setMetrics(...initial);
  await expectTerminalToFit(popup, resizes);
  await expect.poll(() => resizes.at(-1)).toEqual(large);
});

const path = require("node:path");

const output = process.env.PLAYWRIGHT_OUTPUT_DIR || path.join(__dirname, "results");

module.exports = {
  testDir: __dirname,
  testMatch: ["oss.playwright.cjs", "announcements.playwright.cjs", "ssh-layout.playwright.cjs", "vm-ip-visibility.playwright.cjs"],
  workers: 1,
  retries: 0,
  timeout: 30000,
  outputDir: path.join(output, "artifacts"),
  reporter: [["list"], ["json", { outputFile: path.join(output, "report.json") }],
    ["html", { outputFolder: path.join(output, "html"), open: "never" }]],
  use: {
    baseURL: "http://127.0.0.1:5183",
    viewport: { width: 1440, height: 900 },
    trace: "retain-on-failure",
    screenshot: "on",
  },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
  webServer: {
    command: "npm run dev:web -- --port 5183 --strictPort",
    cwd: path.resolve(__dirname, "..", ".."),
    url: "http://127.0.0.1:5183",
    reuseExistingServer: false,
  },
};

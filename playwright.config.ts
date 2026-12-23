import { defineConfig } from "@playwright/test";

const URL = "http://localhost:5190";

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 120_000,
  // One at a time: parallel databases would disturb each other's timings.
  workers: 1,
  use: { baseURL: URL, browserName: "chromium" },
  webServer: { command: "npm run build && npm run preview", url: URL, reuseExistingServer: true, timeout: 120_000 },
});

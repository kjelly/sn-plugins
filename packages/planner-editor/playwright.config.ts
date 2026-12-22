import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.PLANNER_E2E_PORT ?? 5373);
const baseURL = `http://127.0.0.1:${port}`;
const isProd = process.env.E2E_PROD === "1";

export default defineConfig({
  testDir: "./tests/e2e",
  outputDir: process.env.TMPDIR
    ? process.env.TMPDIR + "/planner-results"
    : "test-results",
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"]],
  timeout: 30_000,
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: isProd
      ? `mise exec -- vite preview --host 127.0.0.1 --port ${port} --strictPort`
      : `mise exec -- vite --host 127.0.0.1 --port ${port} --strictPort`,
    url: `${baseURL}/test-host.html`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});

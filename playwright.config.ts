import { type ReporterDescription, defineConfig } from "@playwright/test";

// Parallel checkouts can each run the suite on their own port.
const port = Number(process.env.STUDIO_TEST_PORT || 8790);
const chromiumLaunchOptions = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }
  : {};
const sharedTest = /(?:^|\s)@shared(?:$|\s)/;

export default defineConfig({
  forbidOnly: Boolean(process.env.CI),
  fullyParallel: true,
  reporter: [
    [process.env.CI ? "github" : "list"],
    ...(process.env.GITHUB_STEP_SUMMARY
      ? [["./tests/browser/timing.ts"] as ReporterDescription]
      : []),
  ],
  retries: process.env.CI ? 1 : 0,
  testDir: "./tests/browser",
  workers: process.env.CI ? 3 : 1,
  projects: [
    // Only the phones are touch screens: a touch-capable context reports a coarse pointer, which
    // Studio treats as a touch screen (touch targets, no tooltips).
    {
      name: "desktop",
      workers: 2,
      use: { viewport: { width: 1440, height: 1000 }, launchOptions: chromiumLaunchOptions },
    },
    {
      name: "phone",
      grepInvert: sharedTest,
      use: {
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
        launchOptions: chromiumLaunchOptions,
      },
    },
    {
      name: "phone-webkit",
      grepInvert: sharedTest,
      // Linux WebKit times out when more workers contend for the runner.
      workers: 2,
      use: {
        browserName: "webkit",
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
      },
    },
  ],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    browserName: "chromium",
    screenshot: "only-on-failure",
    trace: "retain-on-failure-and-retries",
  },
  webServer: {
    command: "node tests/browser/server.ts",
    reuseExistingServer: false,
    timeout: 30000,
    url: `http://127.0.0.1:${port}/api/ping`,
    env: { PORT: String(port) },
  },
});

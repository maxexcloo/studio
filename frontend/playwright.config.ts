import { defineConfig } from "@playwright/test";

// Phones are touch screens: a touch-capable context reports a coarse pointer, which Studio treats
// as a touch screen (touch targets, no tooltips).
const phone = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };

export default defineConfig({
  expect: {
    toHaveScreenshot: {
      animations: "disabled",
      caret: "hide",
      maxDiffPixels: 0,
      stylePath: "./e2e/screenshot.css",
    },
  },
  forbidOnly: Boolean(process.env.CI),
  fullyParallel: true,
  globalSetup: "./e2e/global-setup.ts",
  reporter: [[process.env.CI ? "github" : "list"], ["./e2e/screenshot-summary.ts"]],
  retries: process.env.CI ? 1 : 0,
  snapshotPathTemplate: "{testDir}/screenshots/{projectName}/{arg}{ext}",
  testDir: "./e2e",
  // Compared runs report differences without failing; `--update-snapshots=all` writes the baseline.
  updateSnapshots: "none",
  // Functional specs add their own projects beside these, as legacy did: `desktop` (1440×1000),
  // `phone` ({ ...phone, browserName: "chromium" }) and `phone-webkit` ({ ...phone,
  // browserName: "webkit" }), each with `testIgnore: "screenshots.spec.ts"` and the phones with
  // `grepInvert: /(?:^|\s)@shared(?:$|\s)/` so device-independent cases run only on desktop.
  projects: [
    {
      name: "screenshots-desktop",
      testMatch: "screenshots.spec.ts",
      use: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
    },
    {
      name: "screenshots-phone",
      testMatch: "screenshots.spec.ts",
      use: { ...phone, deviceScaleFactor: 2 },
    },
  ],
  use: {
    browserName: "chromium",
    colorScheme: "dark",
    locale: "en-AU",
    reducedMotion: "reduce",
    screenshot: "only-on-failure",
    timezoneId: "Australia/Sydney",
    trace: "retain-on-failure",
  },
});

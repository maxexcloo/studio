import { defineConfig } from "@playwright/test";

// Phones are touch screens: a touch-capable context reports a coarse pointer, which Studio treats
// as a touch screen (touch targets, no tooltips).
const phone = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
const screenshots = "screenshots.spec.ts";
// The Solid app at /next/ has its own specs, which `open` points at its base.
const nextSpecs = "**/next/**";
const nextApp = { metadata: { base: "/next" }, testDir: "./e2e/next" };
// Device- and engine-independent cases run on desktop alone.
const shared = /(?:^|\s)@shared(?:$|\s)/;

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
  projects: [
    {
      name: "screenshots-desktop",
      testMatch: screenshots,
      use: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
    },
    {
      name: "screenshots-phone",
      testMatch: screenshots,
      use: { ...phone, deviceScaleFactor: 2 },
    },
    // Functional specs run apart from the screenshots, on their own Studio (`mise run browser`).
    {
      name: "desktop",
      testIgnore: [screenshots, nextSpecs],
      use: { viewport: { width: 1440, height: 1000 } },
    },
    { name: "phone", grepInvert: shared, testIgnore: [screenshots, nextSpecs], use: phone },
    {
      name: "phone-webkit",
      grepInvert: shared,
      testIgnore: [screenshots, nextSpecs],
      use: { ...phone, browserName: "webkit" },
    },
    { ...nextApp, name: "next-desktop", use: { viewport: { width: 1440, height: 1000 } } },
    { ...nextApp, name: "next-phone", grepInvert: shared, use: phone },
    {
      ...nextApp,
      name: "next-phone-webkit",
      grepInvert: shared,
      use: { ...phone, browserName: "webkit" },
    },
  ],
  use: {
    browserName: "chromium",
    colorScheme: "dark",
    locale: "en-AU",
    reducedMotion: "reduce",
    screenshot: "only-on-failure",
    // Once Studio's service worker takes the page, WebKit sends its requests past `page.route`.
    serviceWorkers: "block",
    timezoneId: "Australia/Sydney",
    trace: "retain-on-failure",
  },
});

import { defineConfig } from "@playwright/test";

// Phones are touch screens: a touch-capable context reports a coarse pointer, which Studio treats
// as a touch screen (touch targets, no tooltips).
const phone = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
// Device- and engine-independent cases run on desktop alone.
const shared = /(?:^|\s)@shared(?:$|\s)/;
// The screen tour takes screenshots rather than testing: its own projects, run by `mise run tour`.
const tour = /tour\.spec\.ts$/;
const functional = { testIgnore: /tour\.(setup|spec)\.ts$/ };
const desktop = { viewport: { width: 1440, height: 1000 } };

export default defineConfig({
  forbidOnly: Boolean(process.env.CI),
  fullyParallel: true,
  globalSetup: "./e2e/global-setup.ts",
  reporter: process.env.CI ? "github" : "list",
  retries: process.env.CI ? 1 : 0,
  testDir: "./e2e",
  projects: [
    { name: "desktop", ...functional, use: desktop },
    { name: "phone", ...functional, grepInvert: shared, use: phone },
    {
      name: "phone-webkit",
      ...functional,
      grepInvert: shared,
      use: { ...phone, browserName: "webkit" },
    },
    { name: "tour-seed", testMatch: /tour\.setup\.ts$/ },
    { name: "tour-desktop", dependencies: ["tour-seed"], testMatch: tour, use: desktop },
    { name: "tour-phone", dependencies: ["tour-seed"], testMatch: tour, use: phone },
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

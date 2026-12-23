import { defineConfig } from "@playwright/test";

// Phones are touch screens: a touch-capable context reports a coarse pointer, which Studio treats
// as a touch screen (touch targets, no tooltips).
export const phone = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
// Device- and engine-independent cases run on desktop alone.
const shared = /(?:^|\s)@shared(?:$|\s)/;

export default defineConfig({
  forbidOnly: Boolean(process.env.CI),
  fullyParallel: true,
  globalSetup: "./e2e/global-setup.ts",
  reporter: process.env.CI ? "github" : "list",
  retries: process.env.CI ? 1 : 0,
  testDir: "./e2e",
  // The screen tour has its own configuration (`mise run tour`).
  testIgnore: /tour\.(setup|spec)\.ts$/,
  projects: [
    { name: "desktop", use: { viewport: { width: 1440, height: 1000 } } },
    { name: "phone", grepInvert: shared, use: phone },
    { name: "phone-webkit", grepInvert: shared, use: { ...phone, browserName: "webkit" } },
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

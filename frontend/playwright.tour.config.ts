import { defineConfig } from "@playwright/test";

import { TOUR_SESSION } from "./e2e/tour";
import base, { phone } from "./playwright.config";

// The screen tour takes screenshots rather than testing, so it runs apart from the functional specs.
const tour = /tour\.spec\.ts$/;
// The fake Radiance answers the tour's prompts with these pictures and clip, so its screens show
// real-looking media; `global-setup.ts` reads it.
process.env.TOUR_SAMPLES = "e2e/samples";

export default defineConfig({
  ...base,
  testIgnore: [],
  projects: [
    { name: "tour-seed", testMatch: /tour\.setup\.ts$/ },
    {
      name: "tour-desktop",
      dependencies: ["tour-seed"],
      testMatch: tour,
      use: { storageState: TOUR_SESSION, viewport: { width: 1440, height: 1000 } },
    },
    {
      name: "tour-phone",
      dependencies: ["tour-seed"],
      testMatch: tour,
      use: { ...phone, storageState: TOUR_SESSION },
    },
    {
      name: "tour-tablet",
      dependencies: ["tour-seed"],
      testMatch: tour,
      use: { storageState: TOUR_SESSION, viewport: { width: 820, height: 1180 }, hasTouch: true },
    },
  ],
});

// Captures each key screen and compares it with the committed baseline. A difference is reported,
// not failed (`screenshot-summary.ts`); only a screen that fails to render fails the run.
import type { Locator, Page } from "@playwright/test";

import { type Seeded, expect, settled, test } from "./fixtures";

/** Opens a screen and returns the landmark that shows it rendered. */
type Open = (page: Page, seeded: Seeded) => Promise<Locator>;

const screens: Record<string, Open> = {
  create: async (page) => {
    await page.goto("/images");
    await page.getByRole("textbox", { name: "Prompt", exact: true }).click();
    return page.getByRole("textbox", { name: "Negative Prompt" });
  },
  dream: async (page) => {
    await page.goto("/dream");
    return page.getByRole("main");
  },
  gallery: async (page, seeded) => {
    await page.goto("/images");
    await expect(page.getByRole("button", { name: /^Open image: / })).toHaveCount(
      seeded.media.length - seeded.uploads.length,
    );
    return page.getByRole("heading", { name: "Images", level: 1 });
  },
  library: async (page) => {
    await page.goto("/library");
    return page.getByRole("dialog", { name: "Library" });
  },
  queue: async (page) => {
    await page.goto("/images");
    await page.getByRole("button", { name: "Open Status" }).click();
    return page.getByRole("dialog", { name: "Queue" });
  },
  result: async (page, seeded) => {
    await page.goto(`/images/${seeded.media[0]}`);
    return page.getByRole("group", { name: "Viewer Header" });
  },
  sets: async (page) => {
    await page.goto("/images/sets");
    return page.getByRole("heading", { name: "Sets", level: 1 });
  },
  settings: async (page) => {
    await page.goto("/settings#appearance");
    return page.getByRole("region", { name: "Settings: Appearance" });
  },
  videos: async (page) => {
    await page.goto("/videos");
    return page.getByRole("heading", { name: "Videos", level: 1 });
  },
  viewer: async (page, seeded) => {
    await page.goto(`/images/${seeded.media.at(-1)}`);
    return page.getByRole("dialog", { name: "Generation" }).getByRole("img");
  },
};

/** Playwright's messages for a missing or different baseline; anything else is a render failure. */
const differences = [
  /(?<pixels>\d+) pixels \(ratio [\d.]+ of all image pixels\) are different/,
  /Expected an image \d+px by \d+px, received \d+px by \d+px/,
  /A snapshot doesn't exist/,
];

/** How a failed comparison differs from the baseline, or nothing for a render failure. */
function difference(page: Page, error: unknown) {
  const match = differences.map((pattern) => pattern.exec(String(error))).find(Boolean);
  if (!match) return undefined;
  if (match.groups?.pixels) {
    const { height, width } = page.viewportSize()!;
    const scale = test.info().project.use.deviceScaleFactor ?? 1;
    const share = Number(match.groups.pixels) / (width * height * scale ** 2);
    return `${(share * 100).toFixed(2)}% changed`;
  }
  return match[0].startsWith("A snapshot") ? "New" : "Size changed";
}

for (const [name, open] of Object.entries(screens)) {
  test(name, async ({ page, seeded }) => {
    await expect(await open(page, seeded)).toBeVisible();
    await settled(page);
    try {
      await expect(page).toHaveScreenshot(`${name}.png`);
    } catch (error) {
      const description = difference(page, error);
      if (!description) throw error;
      test.info().annotations.push({ type: "screenshot", description });
    }
  });
}

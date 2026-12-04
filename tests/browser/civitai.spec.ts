import { type Page, expect, test } from "@playwright/test";

import { civitaiPath, civitaiSearch, maxCivitaiBaseModels } from "../../shared/civitai";
import { chooseView, fixtures, section } from "./fixtures";

const picture = (type: "image" | "video" = "image") => ({
  url: "https://image.civitai.test/full.png",
  thumbnailUrl: "https://image.civitai.test/tile.png",
  type,
  width: 512,
  height: 640,
});

/** Civitai through Studio's API: one model and an image with a prompt, recording what was asked. */
async function civitai(page: Page, { missingPrompt = false } = {}) {
  const asked: string[] = [];
  await page.context().route("https://image.civitai.test/**", (route) =>
    route.fulfill({
      contentType: "image/gif",
      body: Buffer.from("R0lGODlhAQABAAAAACw=", "base64"),
    }),
  );
  await page.route("**/api/civitai/**", (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace("/api/civitai", "");
    asked.push(path + url.search);
    if (path === "/enums") return route.fulfill({ json: { baseModels: ["Flux.1 D", "SDXL 1.0"] } });
    if (path === "/images/9/describe" && route.request().method() === "POST")
      return route.fulfill({ json: { prompt: "A heron standing in a misty pond", negative: "" } });
    if (path === "/models/7")
      return route.fulfill({
        json: {
          model: {
            id: 7,
            name: "Ink Wash",
            type: "LORA",
            creator: "painter",
            baseModel: "Flux.1 D",
            downloads: 1200,
            likes: 80,
            description: "Soft ink washes.",
            tags: ["style"],
            versions: [
              {
                id: 70,
                name: "v2",
                baseModel: "Flux.1 D",
                publishedAt: "2026-11-01",
                trainedWords: ["inkwash"],
                bytes: 2_500_000,
                installable: true,
                images: [picture()],
              },
            ],
          },
        },
      });
    if (path === "/models")
      return route.fulfill({
        json: {
          items: [
            {
              id: 7,
              name: "Ink Wash",
              type: "LORA",
              creator: "painter",
              baseModel: "Flux.1 D",
              downloads: 1200,
              likes: 80,
              image: picture(),
            },
          ],
          nextCursor: null,
        },
      });
    return route.fulfill({
      json: {
        items: [
          {
            id: 9,
            ...picture(path === "/videos" ? "video" : "image"),
            creator: "painter",
            baseModel: "Flux.1 D",
            tags: [{ id: 17, name: "wildlife" }],
            likes: 3,
            recipe: missingPrompt
              ? null
              : {
                  prompt: "a heron in ink wash",
                  negative: "",
                  settings: { steps: 20 },
                  warnings: [],
                },
          },
        ],
        nextCursor: null,
      },
    });
  });
  return asked;
}

test("Civitai base models stop at the supported filter limit @shared", async ({ page }) => {
  await fixtures(page);
  const asked = await civitai(page);
  const baseModels = Array.from(
    { length: maxCivitaiBaseModels + 1 },
    (_, index) => `Base ${index}`,
  );
  await page.route("**/api/civitai/enums", (route) => route.fulfill({ json: { baseModels } }));
  const url = new URLSearchParams({
    civitai: civitaiPath(civitaiSearch("models", { baseModels: baseModels.slice(0, -2) })),
  });
  await page.goto(`/images?${url}`);
  await page.getByRole("button", { name: "Filter Civitai", exact: true }).click();
  const choices = page.getByRole("group", { name: "Base Model", exact: true });
  const lastAllowed = baseModels.at(-2)!;
  const replacement = baseModels.at(-1)!;
  await choices.getByText(lastAllowed, { exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Remove one" })).toBeVisible();
  await expect(choices.getByRole("checkbox", { name: replacement, exact: true })).toBeDisabled();
  await choices.getByText(lastAllowed, { exact: true }).click();
  await choices.getByText(replacement, { exact: true }).click();
  await expect
    .poll(() =>
      asked.some((path) => {
        const selected = new URL(path, "https://civitai.test").searchParams.getAll("baseModels");
        return selected.length === maxCivitaiBaseModels && selected.includes(replacement);
      }),
    )
    .toBe(true);
});

test("Civitai searches and filters models, opens one and installs a version through Library", async ({
  page,
}) => {
  await fixtures(page);
  const asked = await civitai(page);
  let installed: unknown;
  await page.route("**/api/library/imports", (route) => {
    installed = route.request().postDataJSON();
    return route.fulfill({ json: { import: { id: "import-7" } } });
  });
  await page.goto("/images");
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await page.getByRole("menuitem", { name: "Civitai…", exact: true }).click();
  const browser = page.getByRole("dialog", { name: "Civitai" });
  await expect(browser.getByRole("button", { name: "Ink Wash" })).toBeVisible();
  // The browser's page is its link, so the listing survives a reload.
  await expect(page).toHaveURL(/civitai=%2Fmodels/);

  const search = browser.getByRole("textbox", { name: "Search Loaded Results" });
  if (!(await search.isVisible()))
    await browser.getByRole("button", { name: "Search Loaded Results" }).click();
  await search.fill("unrelated");
  await expect(browser.getByText("No matches in loaded results.")).toBeVisible();
  expect(asked.every((path) => !path.includes("query="))).toBe(true);
  await search.fill("ink");
  await expect(browser.getByRole("button", { name: "Ink Wash" })).toBeVisible();
  await browser.getByRole("button", { name: "Search Civitai", exact: true }).click();
  // The provider search opens in its own remembered view, over all time by default.
  await expect.poll(() => asked.at(-1)).toBe("/models?query=ink&period=AllTime");
  await browser.getByRole("button", { name: "Filter Civitai" }).click();
  await page.getByRole("group", { name: "Type" }).getByText("LoRAs").click();
  await expect.poll(() => asked.at(-1)).toBe("/models?query=ink&types=LORA&period=AllTime");
  await page.getByRole("group", { name: "Rating" }).getByText("PG", { exact: true }).click();
  await expect.poll(() => asked.at(-1)).toContain("rating=1");
  await page.keyboard.press("Escape");

  await browser.getByRole("button", { name: "Ink Wash" }).click();
  await expect(browser.getByRole("heading", { name: "Ink Wash" })).toBeVisible();
  expect(asked).toContain("/models/7?rating=1");
  await browser.getByRole("button", { name: "Install (2.5 MB)" }).click();
  await expect
    .poll(() => installed)
    .toEqual({ url: "https://civitai.com/models/7?modelVersionId=70" });
  await page.reload();
  await expect(
    page.getByRole("dialog", { name: "Civitai" }).getByRole("heading", { name: "Ink Wash" }),
  ).toBeVisible();
  expect(asked.filter((path) => path === "/models/7?rating=1")).toHaveLength(2);
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "Civitai" }).getByRole("button", { name: "Ink Wash" }),
  ).toBeVisible();
});

test("Civitai's videos open in a player and Recreate loads the prompt into the composer", async ({
  page,
}) => {
  await fixtures(page);
  const asked = await civitai(page);
  await page.goto("/images?" + new URLSearchParams({ civitai: "/videos" }));
  const browser = page.getByRole("dialog", { name: "Civitai" });
  const tile = browser.getByRole("button", { name: "Video by painter" });
  await expect(tile).toBeVisible();
  expect(asked).toContain("/videos");
  await expect(
    browser
      .getByRole("textbox", { name: "Search Loaded Results" })
      .or(browser.getByRole("button", { name: "Search Loaded Results" })),
  ).toBeVisible();
  // Tiles show a still frame; only the opened video plays.
  await expect(browser.locator("video")).toHaveCount(0);
  await tile.click();
  const viewer = page.getByRole("dialog", { name: "Video by painter" });
  await expect(viewer.locator("video")).toHaveCount(1);
  await viewer.getByRole("button", { name: "Recreate", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Civitai" })).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    "a heron in ink wash",
  );
});

test("Civitai recreates a promptless image with AI @shared", async ({ page }) => {
  await fixtures(page);
  const asked = await civitai(page, { missingPrompt: true });
  await page.goto("/images?" + new URLSearchParams({ civitai: "/images" }));
  const browser = page.getByRole("dialog", { name: "Civitai" });
  await browser.getByRole("button", { name: "Image by painter" }).click();
  const viewer = page.getByRole("dialog", { name: "Image by painter" });
  await viewer.getByRole("button", { name: "Recreate with AI" }).click();
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    "A heron standing in a misty pond",
  );
  expect(asked).toContain("/images/9/describe");
});

test("Library › LoRAs shows the new catalogue entry after a Civitai import @shared", async ({
  page,
}) => {
  await fixtures(page);
  const asked = await civitai(page);
  const record = { id: "import-7", title: "Ink Wash Import", state: "needs-files" };
  let imported = false;
  await page.route("**/api/library/imports", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    imported = true;
    return route.fulfill({ json: { import: record } });
  });
  await page.route("**/api/library/imports/import-7", (route) =>
    route.fulfill({ json: { import: record } }),
  );
  await page.route("**/api/library/items", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            key: "loras/detail.safetensors",
            title: "Detail LoRA",
            kind: "lora",
            installed: false,
          },
          ...(imported
            ? [{ key: "loras/ink.safetensors", title: "Ink Wash", kind: "lora", installed: false }]
            : []),
        ],
      },
    }),
  );
  await page.goto("/library");
  await section(page, "Library", "LoRAs");
  await chooseView(page, "LoRAs", "Available");
  const library = page.getByRole("dialog", { name: "Library" });
  await expect(library.getByText("Detail LoRA", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Civitai", exact: true }).click();
  const browser = page.getByRole("dialog", { name: "Civitai" });
  await browser.getByRole("button", { name: "Ink Wash", exact: true }).click();
  expect(asked).toContain("/models?types=LORA");
  await browser.getByRole("button", { name: "Install (2.5 MB)" }).click();
  const review = page.getByRole("dialog", { name: "Ink Wash Import" });
  await review.getByRole("button", { name: "Done", exact: true }).click();
  await browser.getByRole("button", { name: "Close", exact: true }).click();
  await expect(library.getByText("Ink Wash", { exact: true })).toBeVisible();
});

test("A model's creator is bookmarked, opened from Lists and removed there", async ({ page }) => {
  const { preferences } = await fixtures(page);
  await civitai(page);
  await page.goto("/images?" + new URLSearchParams({ civitai: "/models/7" }));
  const browser = page.getByRole("dialog", { name: "Civitai" });
  const bookmark = browser.getByRole("button", { name: "Bookmark painter's Models" });
  await bookmark.click();
  await expect(bookmark).toHaveAttribute("aria-pressed", "true");
  const path = "/models?sort=Newest&period=AllTime&username=painter";
  await expect
    .poll(() => preferences.preferences.civitaiBookmarks)
    .toEqual([{ id: expect.any(String), name: "painter's Models", path }]);
  await browser.getByRole("button", { name: "Lists", exact: true }).click();
  await page.getByRole("button", { name: "Creators", exact: true }).click();
  await page.getByRole("button", { name: "painter's Models", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`civitai=${encodeURIComponent(path)}`));
  await expect(browser.getByRole("button", { name: "Ink Wash" })).toBeVisible();
  await browser.getByRole("button", { name: "Lists", exact: true }).click();
  await page.getByRole("button", { name: "Creators", exact: true }).click();
  await page.getByRole("button", { name: "Remove painter's Models" }).click();
  await expect.poll(() => preferences.preferences.civitaiBookmarks).toEqual([]);
  await expect(bookmark).toHaveAttribute("aria-pressed", "false");
});

test("Civitai opens each listing in its remembered view and refreshes it @shared", async ({
  page,
}) => {
  await fixtures(page);
  const asked = await civitai(page);
  await page.goto("/images?" + new URLSearchParams({ civitai: "/models" }));
  const browser = page.getByRole("dialog", { name: "Civitai" });
  await expect(browser.getByRole("button", { name: "Ink Wash" })).toBeVisible();
  await browser.getByRole("button", { name: "View", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Newest" }).click();
  await expect.poll(() => asked.at(-1)).toBe("/models?sort=Newest");
  await browser.getByText("Images", { exact: true }).click();
  await expect.poll(() => asked.at(-1)).toBe("/images");
  await browser.getByText("Models", { exact: true }).click();
  await expect(page).toHaveURL(/civitai=%2Fmodels%3Fsort%3DNewest$/);
  const loads = asked.length;
  await browser.getByRole("button", { name: "Refresh" }).click();
  await expect.poll(() => asked.length).toBe(loads + 1);
  expect(asked.at(-1)).toBe("/models?sort=Newest");
});

test("Civitai pins installed models on landing and Back returns from a creator to its model @shared", async ({
  page,
}) => {
  await fixtures(page);
  await civitai(page);
  await page.route("**/api/civitai/models", (route) =>
    route.fulfill({
      json: {
        installed: [
          {
            id: 7,
            name: "Ink Wash",
            type: "LORA",
            baseModel: "Flux.1 D",
            downloads: 1200,
            installed: true,
          },
        ],
        items: [
          { id: 8, name: "New Model", type: "LORA", downloads: 50 },
          { id: 7, name: "Ink Wash", type: "LORA", downloads: 1200 },
        ],
        nextCursor: null,
      },
    }),
  );
  await page.goto("/images?" + new URLSearchParams({ civitai: "/models" }));
  const browser = page.getByRole("dialog", { name: "Civitai" });
  const models = browser.getByRole("list", { name: "Models", exact: true }).getByRole("button");
  await expect(models).toHaveCount(2);
  await expect(browser.getByRole("button", { name: "Back", exact: true })).toBeDisabled();
  await expect(browser.getByRole("button", { name: "Forward", exact: true })).toBeDisabled();
  await expect(models.first()).toHaveAccessibleName("Ink Wash");
  await expect(models.first()).toHaveAccessibleDescription(/Installed/);
  await browser.getByRole("button", { name: "Ink Wash" }).click();
  await browser.getByRole("button", { name: "painter", exact: true }).click();
  await expect(page).toHaveURL(/username%3Dpainter$/);
  await browser.getByRole("button", { name: "Back", exact: true }).click();
  await expect(browser.getByRole("heading", { name: "Ink Wash" })).toBeVisible();
  await browser.getByRole("button", { name: "Back", exact: true }).click();
  await expect(models).toHaveCount(2);
  await expect(models.first()).toHaveAccessibleName("Ink Wash");
  await expect(models.first()).toHaveAccessibleDescription(/Installed/);
});

test("Civitai searches prompts and tags already loaded and follows a media tag @shared", async ({
  page,
}) => {
  await fixtures(page);
  const asked = await civitai(page);
  await page.goto("/images?" + new URLSearchParams({ civitai: "/images?rating=1" }));
  const browser = page.getByRole("dialog", { name: "Civitai" });
  await browser.getByRole("button", { name: "Image by painter" }).click();
  await page.getByRole("button", { name: "wildlife", exact: true }).click();
  await expect
    .poll(() => {
      const { searchParams } = new URL(asked.at(-1) || "/", page.url());
      return [searchParams.get("tagId"), searchParams.getAll("rating")];
    })
    .toEqual(["17", ["1"]]);
  const search = browser.getByRole("textbox", { name: "Search Loaded Results" });
  await search.fill("heron in ink");
  await expect(browser.getByRole("button", { name: "Image by painter" })).toBeVisible();
  await search.fill("unrelated");
  await expect(browser.getByText("No matches in loaded results.")).toBeVisible();
  await browser.getByRole("button", { name: "Filter Civitai" }).click();
  await page.getByRole("group", { name: "Rating" }).getByText("PG-13", { exact: true }).click();
  await expect.poll(() => asked.at(-1)).toContain("rating=2");
  await page.keyboard.press("Escape");
  await browser.getByRole("button", { name: "Clear Search", exact: true }).click();
  await expect(browser.getByRole("button", { name: "Image by painter" })).toBeVisible();
  await browser.getByRole("button", { name: "Filter Civitai" }).click();
  await expect(
    page.getByRole("group", { name: "Rating" }).getByRole("checkbox", { name: "PG-13" }),
  ).toBeChecked();
  await expect(
    page.getByRole("radiogroup", { name: "Tag" }).getByRole("radio", { name: "wildlife" }),
  ).toBeChecked();
  expect(asked.every((path) => !path.includes("prompt="))).toBe(true);
});

test("Civitai keeps only failed imports selected @shared", async ({ page }) => {
  await fixtures(page);
  await civitai(page);
  await page.route("**/api/civitai/images", (route) =>
    route.fulfill({
      json: {
        items: [
          { ...picture(), id: 9, creator: "painter", likes: 3 },
          { ...picture(), id: 10, creator: "sketcher", likes: 2 },
        ],
        nextCursor: null,
      },
    }),
  );
  const requested: string[] = [];
  await page.route("**/api/library/imports", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const { url } = route.request().postDataJSON();
    requested.push(url);
    return route.fulfill({
      json: { import: { id: url, state: url.endsWith("/9") ? "needs-files" : "failed" } },
    });
  });
  await page.goto("/images?" + new URLSearchParams({ civitai: "/images" }));
  const browser = page.getByRole("dialog", { name: "Civitai" });
  const first = browser.getByRole("button", { name: "Image by painter" });
  const second = browser.getByRole("button", { name: "Image by sketcher" });
  await expect(first).toBeVisible();
  await browser.getByRole("button", { name: "Select Items" }).click();
  await browser.getByRole("button", { name: "Select All", exact: true }).click();
  await browser.getByRole("button", { name: "Import", exact: true }).click();
  await expect(browser.getByRole("status").filter({ hasText: "1 Selected" })).toBeVisible();
  await expect(first).toHaveAttribute("aria-pressed", "false");
  await expect(second).toHaveAttribute("aria-pressed", "true");
  expect(requested).toEqual(["https://civitai.com/images/9", "https://civitai.com/images/10"]);
});

test("Civitai media shows its source settings, copyable prompts and linked resources @shared", async ({
  page,
}) => {
  await fixtures(page);
  await civitai(page);
  await page.route("**/api/civitai/images", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            ...picture(),
            id: 9,
            creator: "painter",
            baseModel: "Flux.1 D",
            metadata: {
              browsingLevel: 2,
              createdAt: "2026-11-20T18:30:00Z",
              prompt: "A heron in ink wash",
              negative: "blurry drawing",
              resources: [{ versionId: 70, weight: 0.65 }],
              reactions: { hearts: 42 },
              settings: { sampler: "Euler a" },
            },
            recipe: {
              prompt: "A heron in ink wash",
              negative: "blurry drawing",
              settings: { cfg: 5, steps: 20, seed: "13374206912800322901" },
              warnings: [],
            },
          },
        ],
        nextCursor: null,
      },
    }),
  );
  await page.route("**/api/civitai/model-versions/70", (route) =>
    route.fulfill({
      json: {
        version: { id: 70, modelId: 7, model: "Ink Wash", name: "v2", type: "LORA" },
      },
    }),
  );
  await page.goto("/images?" + new URLSearchParams({ civitai: "/images" }));
  await page.getByRole("button", { name: "Image by painter" }).click();
  const viewer = page.getByRole("dialog", { name: "Image by painter" });
  await expect(viewer.getByRole("link", { name: "Ink Wash · v2" })).toHaveAttribute(
    "href",
    "https://civitai.com/models/7?modelVersionId=70",
  );
  await expect(viewer.getByText("0.65", { exact: true })).toBeVisible();
  await expect(viewer.getByRole("button", { name: "Copy Prompt", exact: true })).toBeVisible();
  await expect(viewer.getByRole("button", { name: "Copy Negative Prompt" })).toBeVisible();
  await expect(viewer.getByText("13374206912800322901")).toBeVisible();
  await expect(viewer.getByText("Euler a")).toBeVisible();
  await expect(viewer.getByText("PG-13")).toBeVisible();
  await expect(viewer.getByRole("link", { name: "Open on Civitai" })).toHaveAttribute(
    "href",
    "https://civitai.com/images/9",
  );
  await expect(viewer.getByRole("button", { name: "Recreate", exact: true })).toBeVisible();
});

test("Civitai viewer steps with horizontal wheel and arrows and stops at the ends @shared", async ({
  page,
}) => {
  await fixtures(page);
  await civitai(page);
  await page.route("**/api/civitai/images", (route) =>
    route.fulfill({
      json: {
        items: [
          { ...picture(), id: 9, creator: "painter", likes: 3 },
          { ...picture(), id: 10, creator: "sketcher", likes: 2 },
        ],
        nextCursor: null,
      },
    }),
  );
  await page.goto("/images?" + new URLSearchParams({ civitai: "/images" }));
  await page.getByRole("button", { name: "Image by painter" }).click();
  const first = page.getByRole("dialog", { name: "Image by painter" });
  await expect(first.getByRole("button", { name: "Previous", exact: true })).toBeDisabled();
  const stage = first.locator('[data-zoom-mode="Fit"]');
  await expect(stage).toBeVisible();
  const { x, y, width, height } = (await stage.boundingBox())!;
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.wheel(80, 0);
  const last = page.getByRole("dialog", { name: "Image by sketcher" });
  await expect(last.getByRole("button", { name: "Next", exact: true })).toBeDisabled();
  await page.keyboard.press("ArrowRight");
  await expect(last).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect(first).toBeVisible();
});

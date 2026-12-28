import type { Page } from "@playwright/test";

import { expect, isPhone, test, upload } from "./fixtures";
import {
  browser,
  civitaiPictures,
  civitaiViewer,
  modelDetails,
  openModel,
  openSource,
  showTab,
} from "./helpers-browse";
import { civitaiMedia } from "./upstream";

// A model whose version has three samples: an image, a video (or another image) and an image without a prompt.
async function samples(page: Page, second: "image" | "video" = "video") {
  await page.route("**/api/plugins/civitai/models/7", async (route) => {
    const res = await route.fetch();
    const model = await res.json();
    const [version] = model.modelVersions;
    version.images = [
      { ...version.images[0], id: 9 },
      {
        ...version.images[0],
        id: 10,
        type: second,
        url: `${civitaiMedia}/10.${second === "video" ? "mp4" : "png"}`,
      },
      { ...version.images[0], id: 11, url: `${civitaiMedia}/11.png` },
    ];
    await route.fulfill({ response: res, json: model });
  });
}
const bar = (page: Page) => page.locator("[data-chrome]").getByRole("toolbar");

test("A Civitai model's Details and comments are apart from its sample's, the side kept while stepping", async ({
  page,
}) => {
  await samples(page);
  await page.route("**/api/plugins/civitai/comments?*", (route) => {
    const asked = new URL(route.request().url()).searchParams;
    return route.fulfill({
      json: {
        items: [
          {
            author: "robin",
            body: `On ${asked.get("kind")} ${asked.get("id")}`,
            created: Date.UTC(2026, 10, 2) / 1000,
            depth: 0,
          },
        ],
      },
    });
  });
  const details = await openModel(page);
  const side = (name: string) => details.getByRole("radio", { name, exact: true });
  const heading = (name: string) => details.getByRole("heading", { name, exact: true });
  await expect(side("Model")).toBeChecked();
  await expect(details.getByText("On model 7", { exact: true })).toBeVisible();
  await expect(heading("Version")).toBeVisible();
  await expect(heading("Prompt")).toHaveCount(0);

  await details.getByText("Image", { exact: true }).click();
  await expect(details.getByText("On media 9", { exact: true })).toBeVisible();
  await expect(details.getByText("On model 7", { exact: true })).toHaveCount(0);
  await expect(heading("Prompt")).toBeVisible();
  await expect(heading("Version")).toHaveCount(0);
  if (isPhone(page)) return;

  // The arrows still page after a press on the toggle.
  await page.keyboard.press("ArrowRight");
  await expect(side("Video")).toBeChecked();
  await expect(details.getByText("On media 10", { exact: true })).toBeVisible();

  // The LoRA it was made with is this model, so its page is the other side.
  await details
    .getByRole("link", { name: /Ink Wash/ })
    .first()
    .click();
  await expect(side("Model")).toBeChecked();
  await expect(details.getByText("On model 7", { exact: true })).toBeVisible();
});

test("A Civitai model's sample imports alone, or all of its version's together", async ({
  page,
  request,
}) => {
  await samples(page);
  const id = await upload(request, "civitai-sample.png", [70, 120, 60]);
  const saved = await (await request.get(`/api/media/${id}`)).json();
  const imports: string[] = [];
  await page.route("**/api/plugins/civitai/media/*/import", (route) => {
    imports.push(
      route
        .request()
        .url()
        .match(/media\/(\d+)/)![1]!,
    );
    return route.fulfill({ json: saved });
  });
  // Another spec may have imported one.
  await page.route("**/api/plugins/civitai/media?ids=*", async (route) => {
    const res = await route.fetch();
    const json = await res.json();
    for (const item of json.items) delete item.mediaId;
    await route.fulfill({ response: res, json });
  });
  await openModel(page);
  if (isPhone(page)) await page.keyboard.press("Escape");
  // One button holds both, on a bar with no room for two.
  const button = bar(page).getByRole("button", { name: /^Import(ed)?$/ });
  const row = (name: string) => page.getByRole("menuitem", { name, exact: true });
  await button.click();
  await row("Import").click();
  await expect.poll(() => imports).toEqual(["9"]);
  await button.click();
  await expect(row("Show in Gallery")).toBeVisible();
  await row("Import All").click();
  await expect(page.getByText("Imported 3 to Images")).toBeVisible();
  expect(imports.slice(1).toSorted()).toEqual(["10", "11", "9"]);
  await expect(button).toHaveAccessibleName("Imported");
  await button.click();
  await expect(row("Show Run")).toBeVisible();
});

test("A Civitai model's tile imports all of its samples @shared", async ({ page, request }) => {
  test.skip(isPhone(page), "A right-click opens the menu");
  await samples(page);
  const id = await upload(request, "civitai-samples.png", [120, 70, 60]);
  const saved = await (await request.get(`/api/media/${id}`)).json();
  let imports = 0;
  await page.route("**/api/plugins/civitai/media/*/import", (route) => {
    imports++;
    return route.fulfill({ json: saved });
  });
  await openSource(page, "Civitai");
  await browser(page)
    .getByRole("link", { name: "Ink Wash", exact: true })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "More in Import", exact: true }).click();
  await page.getByRole("menuitem", { name: "Import All", exact: true }).click();
  await expect(page.getByText("Imported 3 to Images")).toBeVisible();
  expect(imports).toBe(3);
});

test("More Images of a model opened from an image lists the model's, and a reload keeps the sample shown", async ({
  page,
}) => {
  // A reload stalls in Playwright's WebKit while a stand-in video shows.
  await samples(page, "image");
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  await showTab(page, "Images");
  await browser(page).getByRole("link", { name: "Image by painter", exact: true }).first().click();
  await (await modelDetails(page)).getByRole("link", { name: /^Ink Wash/ }).click();
  await expect(page).toHaveURL(/\/browse\/civitai\/models\/7\?/);
  await page.keyboard.press("ArrowRight");
  await expect(page).toHaveURL(/sample=10/);
  await page.reload();
  await expect(page.getByRole("status", { name: "Current Result" })).toHaveText("2 / 3");
  await expect(page).toHaveURL(/sample=10/);

  await page.keyboard.press("Escape");
  await expect(civitaiViewer(page)).toHaveCount(0);
  await browser(page).getByRole("link", { name: "Image by painter", exact: true }).first().click();
  await (await modelDetails(page)).getByRole("link", { name: /^Ink Wash/ }).click();
  await expect(page).toHaveURL(/\/browse\/civitai\/models\/7\?/);
  // A phone's bar keeps its listings in ⋯.
  if (isPhone(page)) {
    await bar(page).getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menuitem", { name: "More Images", exact: true }).click();
  } else await bar(page).getByRole("button", { name: "More Images", exact: true }).click();
  await expect(civitaiViewer(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/browse\/civitai\/images\?.*modelVersion=/);
});

test("A Civitai model pins Install beside its version picker in Details, keeping the viewer bar to image actions @shared", async ({
  page,
}) => {
  await page.route("**/api/settings/deployment", async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), agent: true } });
  });
  const details = await openModel(page);
  await expect(details.getByRole("button", { name: "Install", exact: true })).toBeVisible();
  if (isPhone(page)) await page.keyboard.press("Escape");
  await expect(bar(page).getByRole("button", { name: "Install", exact: true })).toHaveCount(0);
  await expect(bar(page).getByRole("button", { name: "Recreate", exact: true })).toBeVisible();
});

test("An installed LoRA's Civitai page opens the composer with it on, for a member too @shared", async ({
  page,
}) => {
  await page.route("**/api/me", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), role: "user" } });
  });
  await page.route("**/api/plugins/civitai/models/7", async (route) => {
    const response = await route.fetch();
    const model = await response.json();
    Object.assign(model.modelVersions[0], { imported: true, libraryId: "ink-wash" });
    await route.fulfill({ response, json: model });
  });
  await page.route(/\/api\/library\/items\/loras/, (route) =>
    route.fulfill({
      json: {
        items: [
          {
            id: "ink-wash",
            kind: "loras",
            name: "Ink Wash",
            description: "",
            installed: true,
            uncensored: false,
            version: 1,
            data: { family: "sdxl", modelId: 7, versionId: 70 },
          },
        ],
      },
    }),
  );
  await page.route(/\/api\/library\/loras\?/, (route) =>
    route.fulfill({ json: { data: [{ id: "ink-wash", rank: 8 }] } }),
  );
  const details = await openModel(page);
  await expect(details.getByRole("button", { name: "Show in Library" })).toHaveCount(0);
  await details.getByRole("button", { name: "Use in Composer", exact: true }).click();
  const composer = page.getByRole("group", { name: "Generation Inputs", exact: true });
  await composer.getByRole("button", { name: /^LoRAs/ }).click();
  await expect(page.getByRole("dialog", { name: "LoRAs", exact: true })).toContainText("Ink Wash");
});

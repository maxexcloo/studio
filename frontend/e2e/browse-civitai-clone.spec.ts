import { expect, isPhone, test } from "./fixtures";
import {
  browser,
  civitaiPictures,
  civitaiViewer,
  openSource,
  sheet,
  showTab,
} from "./helpers-browse";

test("Clone installs the LoRA an image needs and starts it once that lands @shared", async ({
  page,
}) => {
  await civitaiPictures(page);
  // Installing needs studio-agent beside Radiance, which these tests run without.
  await page.route("**/api/settings/deployment", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), agent: true } });
  });
  // No fixture model takes the image's base.
  await page.route("**/api/models", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    for (const m of body.data) if (m.id === "fixture-cold") m.loraBases = ["Flux.1 D"];
    await route.fulfill({ response, json: body });
  });
  await page.route("**/api/plugins/civitai/media/*/import", (route) => route.abort());
  const run = { id: 1, media: 9, kind: "image", model: "fixture-cold", loras: ["ink-wash"] };
  let items: object[] = [];
  await page.route("**/api/plugins/civitai/runs", (route) => {
    if (route.request().method() === "POST") items = [{ ...run, createdAt: 1 }];
    return route.fulfill({ json: { items } });
  });
  await openSource(page, "Civitai");
  await showTab(page, "Images");
  await browser(page).getByRole("link", { name: "Image by painter", exact: true }).first().click();
  await expect(civitaiViewer(page)).toBeAttached();
  if (isPhone(page)) await page.getByRole("button", { name: "Details", exact: true }).click();
  await page.getByRole("button", { name: "Clone…", exact: true }).click();
  const clone = sheet(page, "Clone");
  await expect(clone.getByRole("switch", { name: "Ink Wash" })).toBeChecked();
  await expect(clone.getByText("Installs first")).toBeVisible();
  const asked = page.waitForRequest(
    (r) => r.method() === "POST" && r.url().endsWith("/api/plugins/civitai/runs"),
  );
  await clone.getByRole("button", { name: "Generate When Ready", exact: true }).click();
  expect((await asked).postDataJSON()).toMatchObject({
    kind: "image",
    loras: [{ version: 70, strength: 0.8 }],
    media: 9,
    model: "fixture-cold",
    request: { prompt: "a heron in ink wash" },
  });
  await expect(clone).toBeHidden();
  await expect(page.getByText("Starts once its LoRA installs").first()).toBeVisible();
});

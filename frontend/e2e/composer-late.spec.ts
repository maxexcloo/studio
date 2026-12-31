// What the composer waits for goes to the draft it was asked for, whichever output is open by then.
import type { Page } from "@playwright/test";

import { expect, holdFirst, open, solidPng, test, unique } from "./fixtures";
import { withLoras } from "./helpers";

const chip = (page: Page, name: string | RegExp) =>
  page.getByRole("group", { name: "Generation Inputs", exact: true }).getByRole("button", { name });
const output = (page: Page, name: "Image" | "Video") =>
  page
    .getByRole("navigation", { name: "Output", exact: true })
    .getByRole("link", { name, exact: true })
    .click();
const prompt = (page: Page) => page.getByRole("textbox", { name: "Prompt", exact: true });

/** Has the account's Check Prompt First on or off for this page alone. */
const checking = (page: Page, reviewFirst: boolean) =>
  page.route("**/api/preferences", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), reviewFirst } });
  });

test("An upload lands in the output it was added to, though another is open by then @shared", async ({
  page,
}) => {
  await open(page, "/create");
  await prompt(page).fill(unique("A harbour at dusk"));
  await chip(page, /^References/).click();
  const picker = page.getByRole("dialog", { name: "References", exact: true });
  const upload = await holdFirst(page, (url) => url.pathname === "/api/reference-assets/upload");
  await picker.getByLabel("Upload Files", { exact: true }).setInputFiles({
    name: "late.png",
    mimeType: "image/png",
    buffer: solidPng(384, 512),
  });
  await upload.asked;
  await page.keyboard.press("Escape");
  await output(page, "Video");
  await expect(page.getByRole("button", { name: /^Generate Video/ })).toBeVisible();
  await upload.answer();
  await output(page, "Image");
  await expect(
    page
      .getByRole("group", { name: "Chosen References", exact: true })
      .getByRole("button", { name: /^Preview / }),
  ).toHaveCount(1);
});

test("Suggested LoRAs join the output they were asked for, and Undo takes them from it @shared", async ({
  page,
  seeded,
}) => {
  await withLoras(page, seeded);
  await open(page, "/create");
  await prompt(page).fill(unique("A harbour in ink"));
  await chip(page, /^LoRAs/).click();
  const picker = page.getByRole("dialog", { name: "LoRAs", exact: true });
  await expect(picker.getByRole("button", { name: /^Ink Wash/ })).toBeVisible();
  const suggesting = await holdFirst(page, (url) => url.pathname === "/api/assistant", {
    loras: [{ name: "ink-wash", strength: 0.7 }],
  });
  await picker.getByRole("button", { name: "Suggest LoRAs", exact: true }).click();
  await suggesting.asked;
  await page.keyboard.press("Escape");
  await output(page, "Video");
  await suggesting.answer();
  const added = page.getByRole("status").filter({ hasText: "LoRA added" });
  await expect(added).toBeVisible();
  const stacked = picker
    .getByRole("list", { name: "LoRA Stack", exact: true })
    .getByRole("switch", { name: "Enable Ink Wash", exact: true });
  await output(page, "Image");
  await chip(page, "LoRAs").click();
  await expect(stacked).toBeChecked();
  await page.keyboard.press("Escape");
  await output(page, "Video");
  await added.getByRole("button", { name: "Undo", exact: true }).click();
  await output(page, "Image");
  await chip(page, "LoRAs").click();
  await expect(picker.getByRole("button", { name: /^Ink Wash/ })).toBeVisible();
  await expect(stacked).toHaveCount(0);
});

for (const first of [true, false])
  test(`A change lands in the output it was asked for ${first ? "to check" : "and runs nothing"} once another is open @shared`, async ({
    page,
  }) => {
    await checking(page, first);
    const jobs: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "POST" && r.url().endsWith("/api/jobs")) jobs.push(r.postData()!);
    });
    await open(page, "/create");
    await prompt(page).fill("a gum tree");
    await chip(page, "AI Tools").click();
    await page
      .getByRole("dialog", { name: "AI Tools", exact: true })
      .getByRole("button", { name: /^Custom…/ })
      .click();
    const ask = page.getByRole("dialog", { name: "Custom Change", exact: true });
    await ask.getByRole("textbox", { name: "Change", exact: true }).fill("make it snow");
    const changing = await holdFirst(page, (url) => url.pathname === "/api/assistant", {
      patch: { prompt: "a gum tree in snow" },
    });
    await ask.getByRole("button", { name: "Change", exact: true }).click();
    await changing.asked;
    await output(page, "Video");
    await prompt(page).fill("a tide coming in");
    await changing.answer();
    await expect(page.getByText("Changing Prompt…", { exact: true })).toBeHidden();
    await expect(prompt(page)).toHaveValue("a tide coming in");
    await output(page, "Image");
    await expect(prompt(page)).toHaveValue("a gum tree in snow");
    expect(jobs).toEqual([]);
  });

test("An enhanced prompt lands in the output Generate was pressed for @shared", async ({
  page,
}) => {
  await checking(page, true);
  await open(page, "/create");
  await chip(page, "AI Tools").click();
  const tools = page.getByRole("dialog", { name: "AI Tools", exact: true });
  await tools.getByRole("button", { name: /^Fix Issues/ }).click();
  await page.keyboard.press("Escape");
  await prompt(page).fill("a gum tree");
  const enhancing = await holdFirst(page, (url) => url.pathname === "/api/assistant", {
    text: "a tall gum tree at noon",
  });
  // Generate says what it does while there is a prompt to check, and again once it is written.
  await page.getByRole("button", { name: "Check Prompt", exact: true }).click();
  await enhancing.asked;
  await output(page, "Video");
  await prompt(page).fill("a tide coming in");
  await enhancing.answer();
  await expect(page.getByText("Enhancing Prompt…", { exact: true })).toBeHidden();
  await expect(prompt(page)).toHaveValue("a tide coming in");
  await output(page, "Image");
  await expect(prompt(page)).toHaveValue("a tall gum tree at noon");
  await expect(page.getByRole("button", { name: "Generate Image", exact: true })).toBeVisible();
});

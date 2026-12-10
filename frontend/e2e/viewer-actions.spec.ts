import type { APIRequestContext, Page } from "@playwright/test";

import { expect, generate, openDetails, test, tile, unique, viewer } from "./fixtures";

/** Opens a new result in the viewer once its action bar shows. */
async function open(page: Page, request: APIRequestContext) {
  const prompt = unique("A viewed jetty");
  const [media] = (await generate(request, { prompt })).results;
  await page.goto(`/images/${media}`);
  await expect(viewer(page).getByRole("button", { name: "Edit", exact: true })).toBeVisible();
  return { media: media!, prompt };
}

const action = (page: Page, name: string) =>
  viewer(page).getByRole("button", { name, exact: true });

test("Dislike's reason fixes the image as a new version and dislikes the original", async ({
  page,
  request,
}) => {
  const { media } = await open(page, request);
  await action(page, "Dislike").click();
  await page.getByRole("menuitem", { name: "Hands", exact: true }).click();
  await expect(action(page, "Dislike")).toHaveAttribute("aria-pressed", "true");
  const read = async (path: string) => (await request.get(`/api/media/${media}${path}`)).json();
  await expect.poll(async () => (await read("")).verdict).toBe("dislike");
  // The fix reruns the rewritten prompt on the same seed as the original's next version.
  await expect
    .poll(async () =>
      ((await read("/versions")) as { prompt: string }[]).map((each) => each.prompt),
    )
    .toContain("A deterministic Studio fixture reply.");
});

test("R runs the shown image again and P recreates it in the composer @shared", async ({
  page,
  request,
}) => {
  const { prompt } = await open(page, request);
  const runs = async () =>
    (await (await request.get(`/api/media?${new URLSearchParams({ q: prompt })}`)).json()).items
      .length;
  expect(await runs()).toBe(1);
  await viewer(page).getByRole("img", { name: prompt, exact: true }).focus();
  await page.keyboard.press("r");
  await expect.poll(runs).toBe(2);
  await page.keyboard.press("p");
  await expect(viewer(page)).toBeHidden();
  await expect(
    page
      .getByRole("region", { name: "Generate", exact: true })
      .getByRole("textbox", { name: "Prompt", exact: true }),
  ).toHaveValue(prompt);
});

test("Escape leaves the prompt, then closes Details, then the viewer @shared", async ({
  page,
  request,
}) => {
  const { prompt } = await open(page, request);
  const details = await openDetails(page, prompt);
  const field = viewer(page).getByRole("textbox", { name: "Prompt", exact: true });
  await field.fill(`${prompt} at dusk`);
  await page.keyboard.press("Escape");
  await expect(field).not.toBeFocused();
  await expect(field).toHaveValue(`${prompt} at dusk`);
  await expect(details).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(details).toBeHidden();
  await expect(viewer(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewer(page)).toBeHidden();
  await expect(tile(page, prompt)).toBeFocused();
});

test("Share copies the prompt and the Details rows @shared", async ({ context, page, request }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const { prompt } = await open(page, request);
  const copy = async (name: string) => {
    await action(page, "Share").click();
    await page.getByRole("menuitem", { name, exact: true }).click();
    return page.evaluate(() => navigator.clipboard.readText());
  };
  await expect.poll(() => copy("Copy Prompt")).toBe(prompt);
  const copied = await copy("Copy Details");
  expect(copied.split("\n").slice(0, 3)).toEqual([
    `Prompt: ${prompt}`,
    "Model: Fixture Image",
    "Seed: 0",
  ]);
});

test("Save as Preset… keeps the viewer open and adds the preset to the Library @shared", async ({
  page,
  request,
}) => {
  await open(page, request);
  const name = unique("Jetty preset");
  await action(page, "Recreate").click();
  await page.getByRole("menuitem", { name: "Save as Preset…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Save as Preset", exact: true });
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(viewer(page)).toBeVisible();
  await page.goto("/library#presets");
  await expect(page.getByRole("row", { name, exact: true })).toContainText("Image");
});

test("The prompt's AI menu starts a chat draft that names the image", async ({ page, request }) => {
  const { media } = await open(page, request);
  await action(page, "AI for Prompt").click();
  await expect(
    page.getByRole("menuitem", { name: "Ask for a Change…", exact: true }),
  ).toBeVisible();
  await page.getByRole("menuitem", { name: "Chat About This", exact: true }).click();
  await expect(page).toHaveURL(/\/chat(\/new)?$/);
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveValue(
    `About gallery image ${media}: `,
  );
});

test("Recreate runs the viewer's edited prompt, as many as the original made @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A counted jetty");
  const [media] = (await generate(request, { prompt, count: 2 })).results;
  await page.goto(`/images/${media}`);
  await viewer(page)
    .getByRole("textbox", { name: "Prompt", exact: true })
    .fill(`${prompt} at dusk`);
  await action(page, "Recreate").click();
  await expect(page.getByRole("radio", { name: "2", exact: true })).toBeChecked();
  await page.getByRole("menuitem", { name: "Run Again", exact: true }).click();
  await expect
    .poll(
      async () =>
        (
          (await (await request.get(`/api/media/${media}/versions`)).json()) as { prompt: string }[]
        ).filter((each) => each.prompt === `${prompt} at dusk`).length,
    )
    .toBe(2);
});

test("Edit's Model is remembered and its changes run on it", async ({ page, request }) => {
  await open(page, request);
  await action(page, "Edit").click();
  await page.getByRole("menuitem", { name: "Model", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Fixture Inpaint", exact: true }).click();
  const { media } = await open(page, request);
  await action(page, "Edit").click();
  const sent = page.waitForRequest(
    (request) => new URL(request.url()).pathname === "/api/plugins/chat/edit",
  );
  await page.getByRole("menuitem", { name: "Ask for a Change…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Ask for a Change", exact: true });
  // The fake chat model replies with whatever follows `fixture:reply`.
  await dialog
    .getByRole("textbox", { name: "Change", exact: true })
    .fill(`fixture:reply ${JSON.stringify({ prompt: unique("A jetty at dusk") })}`);
  await dialog.getByRole("button", { name: "Edit", exact: true }).click();
  expect((await sent).postDataJSON()).toMatchObject({
    generationModel: "fixture-inpaint",
    id: media,
  });
});

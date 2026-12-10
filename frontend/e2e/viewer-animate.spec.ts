import type { APIRequestContext, Page } from "@playwright/test";

import { expect, generate, test, unique, viewer } from "./fixtures";

/** Opens a new image in the viewer and its Animate menu. */
async function openAnimate(page: Page, request: APIRequestContext) {
  const [media] = (await generate(request, { prompt: unique("An animated jetty") })).results;
  await page.goto(`/images/${media}`);
  await viewer(page).getByRole("button", { name: "Animate", exact: true }).click();
  return { media: media!, menu: page.getByRole("menu", { name: "Animate", exact: true }) };
}

/** The videos made from `media`, by the prompt and length each was asked for. */
const videos = async (request: APIRequestContext, media: number) =>
  (
    (await (await request.get(`/api/media/${media}/versions`)).json()) as {
      kind: string;
      prompt: string;
      settings: { seconds?: number };
    }[]
  )
    .filter((each) => each.kind === "video")
    .map(({ prompt, settings }) => ({ prompt, seconds: settings.seconds }));

test("An Animate theme queues a video of the chosen Length from the image", async ({
  page,
  request,
}) => {
  const { media, menu } = await openAnimate(page, request);
  // Length offers the clips the fake video model's card makes: 17 to 161 frames at 16 fps.
  await expect(menu.getByText("6 s", { exact: true })).toHaveCount(0);
  await menu.getByText("5.1 s", { exact: true }).click();
  await menu.getByRole("menuitem", { name: "General", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Reveal/ }).click();
  // The chat model writes the motion prompt, which the video model runs.
  await expect
    .poll(() => videos(request, media))
    .toEqual([{ prompt: "A deterministic Studio fixture reply.", seconds: 5.0625 }]);
});

test("Animate's Model is remembered, offers that model's lengths and runs the video", async ({
  page,
  request,
}) => {
  // model-names.spec.ts may have named this model in the Library meanwhile.
  const frames = /^(Fixture Video Frames|Keyframe Motion)$/;
  const first = await openAnimate(page, request);
  await first.menu.getByRole("menuitem", { name: "Model", exact: true }).click();
  await page.getByRole("menuitemradio", { name: frames }).click();
  const { media, menu } = await openAnimate(page, request);
  await menu.getByRole("menuitem", { name: "Model", exact: true }).click();
  const chosen = page.getByRole("menuitemradio", { name: frames });
  await expect(chosen).toBeChecked();
  await chosen.click();
  // Its card starts at 9 frames of 23.976 fps.
  await menu.getByText("0.4 s", { exact: true }).click();
  const sent = page.waitForRequest(
    (request) => new URL(request.url()).pathname === "/api/plugins/chat/animate",
  );
  await menu.getByRole("menuitem", { name: "Custom…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Custom Motion", exact: true });
  await dialog.getByRole("textbox", { name: "Motion", exact: true }).fill("The tide rolls in");
  await dialog.getByRole("button", { name: "Animate", exact: true }).click();
  expect((await sent).postDataJSON()).toMatchObject({
    generationModel: "fixture-video-frames",
    ids: [media],
  });
});

test("Custom… animates the motion it is given and Length is remembered @shared", async ({
  page,
  request,
}) => {
  const first = await openAnimate(page, request);
  await first.menu.getByText("3.1 s", { exact: true }).click();
  const { media, menu } = await openAnimate(page, request);
  await expect(menu.getByRole("radio", { name: "3.1 s", exact: true })).toBeChecked();
  const sent = page.waitForRequest(
    (request) => new URL(request.url()).pathname === "/api/plugins/chat/animate",
  );
  await menu.getByRole("menuitem", { name: "Custom…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Custom Motion", exact: true });
  await dialog.getByRole("textbox", { name: "Motion", exact: true }).fill("The tide rolls in");
  await dialog.getByRole("button", { name: "Animate", exact: true }).click();
  await expect(dialog).toBeHidden();
  expect((await sent).postDataJSON()).toMatchObject({
    ids: [media],
    instruction: "The tide rolls in",
    seconds: 3.0625,
    theme: "custom",
  });
  await expect.poll(async () => (await videos(request, media)).length).toBe(1);
});

test("Review Motion Prompt… writes the prompt for editing and Animate queues exactly it", async ({
  page,
  request,
}) => {
  const { media, menu } = await openAnimate(page, request);
  await menu.getByRole("menuitem", { name: "Review Motion Prompt…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Motion Prompt", exact: true });
  const prompt = dialog.getByRole("textbox", { name: "Motion Prompt", exact: true });
  await expect(prompt).toHaveValue("A deterministic Studio fixture reply.");
  await prompt.fill("The tide rolls in under the jetty");
  await dialog.getByRole("button", { name: "Animate", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect
    .poll(async () => (await videos(request, media)).map((video) => video.prompt))
    .toEqual(["The tide rolls in under the jetty"]);
});

test("Animate shows it is writing the motion prompt until the prompt arrives", async ({
  page,
  request,
}) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/plugins/chat/animate/prompts", async (route) => {
    await held;
    await route.continue();
  });
  const { menu } = await openAnimate(page, request);
  await menu.getByRole("menuitem", { name: "Review Motion Prompt…", exact: true }).click();
  const animate = viewer(page).getByRole("button", { name: "Animate", exact: true });
  await expect(
    viewer(page).getByRole("status").filter({ hasText: "Writing Motion Prompt…" }),
  ).toBeAttached();
  await expect(animate).toHaveAttribute("aria-description", "Writing Motion Prompt…");
  release();
  await expect(page.getByRole("dialog", { name: "Motion Prompt", exact: true })).toBeVisible();
  await expect(animate).not.toHaveAttribute("aria-description");
});

test("Custom Motion ends with Cancel and Animate, and Cancel closes it without animating", async ({
  page,
  request,
}) => {
  const { media, menu } = await openAnimate(page, request);
  await menu.getByRole("menuitem", { name: "Custom…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Custom Motion", exact: true });
  await dialog.getByRole("textbox", { name: "Motion", exact: true }).fill("The tide rolls in");
  await expect(dialog.getByRole("button", { name: "Animate", exact: true })).toBeEnabled();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(await videos(request, media)).toEqual([]);
});

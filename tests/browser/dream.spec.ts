import { readFileSync } from "node:fs";

import { type Locator, type Page, expect, test } from "@playwright/test";

import { dreamItem, expandAssistantMenu, fixtures, serveDream, stamp } from "./fixtures";

/** Opens a route-backed Dream view from its menu. */
async function showView(page: Page, name: string | RegExp) {
  await page.getByRole("button", { name: "Dream View", exact: true }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}
async function expectActions(scope: Locator, names: string[]) {
  const actions = scope.getByRole("button");
  await expect(actions).toHaveCount(names.length);
  for (const [index, name] of names.entries())
    await expect(actions.nth(index)).toHaveAccessibleName(name);
}

async function showMedia(page: Page, name: "Images" | "Videos") {
  await page.getByRole("radio", { name: new RegExp(`^${name}\\b`) }).press("Space");
}
function comparison(
  id: string,
  question: string,
  ...items: [ReturnType<typeof dreamItem>, ReturnType<typeof dreamItem>]
) {
  return items.map((item, side) => ({
    ...item,
    dream: {
      ...item.dream,
      pair: { id, side, question, label: side ? "Later" : "Earlier" },
    },
  }));
}
/** Uses the shared Details panel on desktop and its sheet on phones. */
async function previewDetails(preview: Locator, phone: boolean) {
  const toggle = preview.getByRole("button", { name: "Generation Details", exact: true });
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  return phone
    ? preview
        .page()
        .getByRole("dialog")
        .filter({
          has: preview.page().getByRole("button", { name: "Close Details", exact: true }),
        })
    : preview.getByRole("complementary", { name: "Generation Details", exact: true });
}
async function closeDetails(preview: Locator, panel: Locator, phone: boolean) {
  if (phone) await panel.getByRole("button", { name: "Close Details", exact: true }).press("Enter");
  else await preview.getByRole("button", { name: "Generation Details", exact: true }).click();
  await expect(panel).toBeHidden();
}
/** Fills a text box in a dialog, through its full-screen editor on phones. */
async function fillBox(scope: Locator, name: string, value: string, phone: boolean) {
  const box = scope.getByRole("textbox", { name, exact: true });
  if (!phone) return box.fill(value);
  await box.click();
  const sheet = scope.page().getByRole("dialog", { name, exact: true });
  const field = sheet.getByRole("textbox", { name, exact: true });
  await field.click();
  await field.fill(value);
  await sheet.getByRole("button", { name: `Close ${name}`, exact: true }).click();
}

/** Turns Use LoRAs on or off in a project form's Allowed Inputs. */
async function useLoras(form: Locator, on: boolean) {
  const toggle = form.getByRole("switch", { name: "Use LoRAs", exact: true });
  await toggle.dispatchEvent("click");
  await expect(toggle).toBeChecked({ checked: on });
}

/**
 * Drags sideways across `target` by `dx`: a finger where Chromium can send touches (the bug this
 * guards was touch-only), the mouse elsewhere.
 */
async function drag(page: Page, target: Locator, dx: number, dy = 0) {
  await expect(target).toBeVisible();
  const box = (await target.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const steps = 8;
  const chromium = page.context().browser()?.browserType().name() === "chromium";
  if (test.info().project.use.hasTouch && chromium) {
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: string, at?: number, down = y) =>
      cdp.send("Input.dispatchTouchEvent", {
        type: type as "touchStart",
        touchPoints: at === undefined ? [] : [{ x: at, y: down }],
      });
    await touch("touchStart", x);
    for (let step = 1; step <= steps; step++)
      await touch("touchMove", x + (dx * step) / steps, y + (dy * step) / steps);
    await touch("touchEnd");
    return;
  }
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + (dy || 4), { steps });
  await page.mouse.up();
}

const current = (page: Page) => page.getByRole("group", { name: "Current Dream", exact: true });
/** Clicks an action in full screen's Dream bar, whose Recreate ▾ holds More Like This and Variations. */
async function dreamAction(page: Page, name: string) {
  const actions = page.getByRole("group", { name: "Dream Actions" });
  if (!["More Like This", "Variations"].includes(name))
    return actions.getByRole("button", { name, exact: true }).click();
  await actions.getByRole("button", { name: "Recreate", exact: true }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}
const verdicts = (state: Awaited<ReturnType<typeof serveDream>>) =>
  state.requests.map((request) => `${request.method} ${request.path}`);

async function confirmPass(page: Page, reason = "Not My Taste") {
  const menu = page.getByRole("menu", { name: "Pass Reason", exact: true });
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: reason, exact: true }).click();
}

test("A Dream project's viewer keeps its source if Edit cannot prepare its draft @shared", async ({
  page,
}) => {
  await fixtures(page);
  const dream = await serveDream(page, {
    projects: [
      {
        id: "coast",
        name: "Coast",
        brief: { description: "", styles: "", avoid: "" },
        constraints: { profiles: [], aspects: [], resolutions: [], loras: [], ranges: {} },
      },
    ],
    unseen: ["one", "two"].map((id) => {
      const item = dreamItem(id);
      return { ...item, dream: { ...item.dream, projectId: "coast" } };
    }),
  });
  await page.route("**/api/reference-assets/from-gallery", (route) =>
    route.fulfill({ status: 503, json: { error: "The reference could not be prepared." } }),
  );
  await page.goto("/dream/projects");
  await page.getByRole("button", { name: "View Dream prompt one", exact: true }).click();
  const preview = page.getByRole("dialog", { name: "Generation", exact: true });
  await dreamAction(page, "Edit");
  await expect(page.getByRole("alert")).toHaveText("The reference could not be prepared.");
  await expect(preview.getByRole("img", { name: "Dream prompt one" })).toBeVisible();
  expect(verdicts(dream)).not.toContain("POST /api/dream/one/keep");

  await page.unroute("**/api/reference-assets/from-gallery");
  await dreamAction(page, "Edit");
  await expect(preview).toBeHidden();
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    "Dream prompt one",
  );
  expect(verdicts(dream)).toContain("POST /api/dream/one/keep");
});

test("Dream centres whole portrait, landscape and square card images @shared", async ({ page }) => {
  await fixtures(page);
  const shapes = [
    ["portrait", 832, 1216],
    ["landscape", 1216, 832],
    ["square", 1024, 1024],
  ] as const;
  await serveDream(page, {
    unseen: shapes.map(([id, width, height]) => {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="teal"/></svg>`;
      const url = `data:image/svg+xml,${encodeURIComponent(svg)}`;
      return dreamItem(id, { width, height, url, thumbnailUrl: url });
    }),
  });
  await page.goto("/dream");
  const checked = [];
  for (const index of shapes.keys()) {
    const image = current(page).getByRole("img");
    await expect(image).toBeInViewport();
    await expect
      .poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth))
      .toBeGreaterThan(0);
    const label = (await image.getAttribute("alt"))!;
    checked.push(label);
    await dreamAction(page, "Accept");
    if (index + 1 < shapes.length) await expect(image).not.toHaveAttribute("alt", label);
  }
  expect(checked.sort()).toEqual(shapes.map(([id]) => `Dream prompt ${id}`).sort());
});

test("The Dream deck judges results with keys, a drag and its buttons", async ({
  page,
  isMobile,
}) => {
  await fixtures(page);
  const dream = await serveDream(page, {
    unseen: [
      dreamItem("one", {
        width: 1600,
        height: 900,
        dream: { ...dreamItem("one").dream, why: "Exploring new ground · The harbour at dusk" },
      }),
      ...["two", "three", "four"].map((id) => dreamItem(id)),
      dreamItem("five", {
        dream: {
          ...dreamItem("five").dream,
          arm: "exploit",
          why: "A familiar scene in quieter light.",
          brief: "Mist on the harbour's edge",
          inputs: { tasteOff: true },
        },
      }),
    ],
  });
  await page.goto("/images");
  await page.getByRole("link", { name: "Dream", exact: true }).click();
  await expect(page).toHaveURL(/\/dream$/);
  const caption = current(page).getByRole("group", { name: "Result Caption", exact: true });
  await expect(caption.getByText("Dream Prompt One", { exact: true })).toBeVisible();
  await expect(caption.getByText(/1600 × 900/)).toBeVisible();
  await expect(caption).not.toContainText("The harbour at dusk");
  await expect(
    current(page).getByRole("img", { name: "Dream prompt one", exact: true }),
  ).toBeVisible();

  // Undo stands before the card’s round verdict buttons.
  const bar = page.getByRole("group", { name: "Dream Actions" });
  const dreamActions = ["Undo", "Report", "Pass", "Super Like", "Accept", "Animate", "AI"];
  await expectActions(bar, dreamActions);
  const undo = page.getByRole("button", { name: "Undo", exact: true });
  await expect(undo).toBeDisabled();
  // The square card after the wide one keeps the same box, so neither it nor the buttons move.
  const boxes = async () => [await current(page).boundingBox(), await bar.boundingBox()];
  const steady = await boxes();
  await page.keyboard.press("ArrowRight");
  await expect(
    current(page).getByRole("img", { name: "Dream prompt two", exact: true }),
  ).toBeVisible();
  await expect.poll(boxes).toEqual(steady);
  await undo.click();
  await expect(
    current(page).getByRole("img", { name: "Dream prompt one", exact: true }),
  ).toBeVisible();
  await expect(undo).toBeDisabled();
  await page.keyboard.press("ArrowRight");
  await expect(
    current(page).getByRole("img", { name: "Dream prompt two", exact: true }),
  ).toBeVisible();
  // U undoes from the keyboard too.
  await page.keyboard.press("u");
  await expect(
    current(page).getByRole("img", { name: "Dream prompt one", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(
    current(page).getByRole("img", { name: "Dream prompt two", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect(
    current(page).getByRole("img", { name: "Dream prompt three", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("ArrowUp");
  await expect(
    current(page).getByRole("img", { name: "Dream prompt four", exact: true }),
  ).toBeVisible();

  // A full drag passes the card; a short one springs back.
  const box = (await current(page).boundingBox())!;
  const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(centre.x, centre.y);
  await page.mouse.down();
  await page.mouse.move(centre.x - 20, centre.y);
  await page.mouse.up();
  await expect(
    current(page).getByRole("img", { name: "Dream prompt four", exact: true }),
  ).toBeVisible();
  await page.mouse.move(centre.x, centre.y);
  await page.mouse.down();
  await page.mouse.move(centre.x - box.width / 2, centre.y + 10, { steps: 8 });
  await page.mouse.up();
  await expect(
    current(page).getByRole("img", { name: "Dream prompt five", exact: true }),
  ).toBeVisible();

  // The preview shows the card's full text in Details and judges with the deck's buttons.
  await current(page).getByRole("button", { name: "View", exact: true }).click();
  const preview = page.getByRole("dialog", { name: "Generation", exact: true });
  const details = await previewDetails(preview, isMobile);
  await expect(details).toContainText("A familiar scene in quieter light.");
  await expect(details).toContainText("Taste was off when this idea was written.");
  await expect(details.getByRole("link", { name: "View Taste" })).toHaveAttribute(
    "href",
    "/settings#taste",
  );
  await expect(details.getByText("Mist on the harbour's edge", { exact: true })).toBeVisible();
  await expect(details.getByText("Dream prompt five", { exact: true }).last()).toBeVisible();
  await closeDetails(preview, details, isMobile);
  await expectActions(preview.getByRole("group", { name: "Dream Actions" }), dreamActions);
  await preview.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(preview).toBeHidden();
  await expect(page.getByText("Nothing new yet.", { exact: true })).toBeVisible();
  // Up likes: it accepts the result and rates it Liked.
  await expect
    .poll(() => verdicts(dream))
    .toEqual([
      "POST /api/dream/one/keep",
      "POST /api/dream/undo",
      "POST /api/dream/one/keep",
      "POST /api/dream/undo",
      "POST /api/dream/one/keep",
      "POST /api/dream/pass",
      "POST /api/dream/three/super-like",
      "POST /api/dream/pass",
      "POST /api/dream/five/keep",
    ]);
  expect(dream.requests[1].body).toEqual({ ids: ["one"] });
  expect(dream.requests[6].body).toEqual({});
});

test("Dream and Library Review keep separate Images and Videos, with paged review and Undo", async ({
  page,
}) => {
  await fixtures(page);
  const library = [
    dreamItem("library-old", {
      dream: undefined,
      settings: undefined,
      title: "Older Library Image",
    }),
    dreamItem("library-video", { dream: undefined, title: "Library Video", type: "video" }),
    dreamItem("library-image", { dream: undefined, title: "Library Image" }),
    dreamItem("library-third", { dream: undefined, title: "Third Library Image" }),
  ];
  const dream = await serveDream(page, {
    unseen: [dreamItem("last-image"), dreamItem("last-video", { type: "video" })],
    library,
  });
  await page.goto("/dream");
  await expect(current(page)).toBeVisible();
  await expect(current(page).getByText("Dream Prompt Last-Image", { exact: true })).toBeVisible();
  await expect(page.getByRole("radio", { name: "Images (1)", exact: true })).toBeChecked();
  await page.getByRole("button", { name: "Accept", exact: true }).click();
  const video = page.getByRole("group", { name: "Current Gallery Video" });
  const image = page.getByRole("group", { name: "Current Gallery Image" });
  const undo = page.getByRole("button", { name: "Undo", exact: true });
  await expect(page.getByText("Nothing new yet.", { exact: true })).toBeVisible();
  await expect(image).toHaveCount(0);

  await showMedia(page, "Videos");
  await expect(current(page).getByText("Dream Prompt Last-Video", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Accept", exact: true }).click();
  await showView(page, "Library Review");
  await expect(page).toHaveURL(/\/dream\/library$/);
  await expect(page.getByRole("radio", { name: "Videos (1)", exact: true })).toBeChecked();
  await expect(video.getByText("Library Video", { exact: true })).toBeVisible();
  await expect(undo).toBeDisabled();
  await page.getByRole("button", { name: "Super Like", exact: true }).click();
  await expect(page.getByText("Library review is complete.")).toBeVisible();
  await expect.poll(() => dream.library[1].rating).toBe("liked");

  await showMedia(page, "Images");
  await expect(page.getByRole("radio", { name: "Images (3)", exact: true })).toBeChecked();
  await expect(image.getByText("Older Library Image", { exact: true })).toBeVisible();
  await expect(undo).toBeDisabled();

  await page.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(image.getByText("Library Image", { exact: true })).toBeVisible();
  await expect.poll(() => dream.reviewed.has("library-old")).toBe(true);
  await page.getByRole("button", { name: "Super Like", exact: true }).click();
  await expect(image.getByText("Third Library Image", { exact: true })).toBeVisible();
  await expect.poll(() => dream.library[2].rating).toBe("liked");
  await page.getByRole("button", { name: "Pass", exact: true }).press("Shift+F10");
  await confirmPass(page);
  await expect(page.getByText("Library review is complete.")).toBeVisible();
  await expect.poll(() => dream.library[3].rating).toBe("disliked");

  await undo.click();
  await expect(image.getByText("Third Library Image", { exact: true })).toBeVisible();
  await expect.poll(() => dream.library[3].rating).toBeUndefined();
  await undo.click();
  await expect(image.getByText("Library Image", { exact: true })).toBeVisible();
  await expect.poll(() => dream.library[2].rating).toBeUndefined();
  await undo.click();
  await expect(image.getByText("Older Library Image", { exact: true })).toBeVisible();
  await expect.poll(() => dream.reviewed.has("library-old")).toBe(false);
  await showMedia(page, "Videos");
  await undo.click();
  await expect(video.getByText("Library Video", { exact: true })).toBeVisible();
  await expect.poll(() => dream.library[1].rating).toBeUndefined();

  await showView(page, "Dream");
  await undo.click();
  await expect(current(page).getByText("Dream Prompt Last-Video", { exact: true })).toBeVisible();
  await showMedia(page, "Images");
  await undo.click();
  await expect(current(page).getByText("Dream Prompt Last-Image", { exact: true })).toBeVisible();
});

test("Library Review scopes templates and applies the saved Review Prompt choice", async ({
  page,
}) => {
  await fixtures(page);
  await serveDream(page, {
    library: [
      dreamItem("bird", { dream: undefined, settings: { profileId: "image:test", seed: 717 } }),
    ],
  });
  const choices = [
    { id: "edit-light", label: "Edit the Light", actions: ["edit"], group: "Lighting & Weather" },
    { id: "recreate-scene", label: "Recreate the Scene", actions: ["recreate"], group: "Reframe" },
  ];
  const queued: unknown[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/api\/sessions\/[^/]+\/generations$/.test(request.url()))
      queued.push(request.postDataJSON());
  });
  await page.route("**/api/assistant", (route) =>
    route.fulfill({ json: { available: true, changes: choices, themes: [] } }),
  );
  await page.route("**/api/suggestions", (route) => {
    const { surface, templateId } = route.request().postDataJSON();
    if (surface === "viewer")
      return route.fulfill({
        json: { suggestions: [{ label: "Closer Crop", request: "crop closer" }] },
      });
    if (surface !== "change") return route.fallback();
    return route.fulfill({
      json:
        templateId === "edit-light"
          ? { suggestions: [], reason: "No matching change" }
          : {
              suggestions: [
                { action: "recreate", prompt: "A coastal bird", request: "change scene" },
              ],
            },
    });
  });
  await page.goto("/dream/library");
  const suggest = page
    .getByRole("group", { name: "Dream Actions" })
    .getByRole("button", { name: "AI", exact: true });
  for (const choice of choices) {
    await suggest.click();
    const row = (name: string) => page.getByRole("menuitem", { name, exact: true });
    const review = row("Review Prompt");
    if (choice.id === "recreate-scene") {
      await review.click();
      await expect(review).toHaveAttribute("aria-checked", "true");
    }
    const menu = page.getByRole("menu").first();
    await expandAssistantMenu(menu, "Templates");
    const sent = page.waitForRequest(
      (request) =>
        request.url().endsWith("/api/suggestions") && request.postDataJSON().surface === "change",
    );
    await row(choice.id === "edit-light" ? "Edit" : "Recreate").click();
    await row(choice.group).click();
    await row(choice.label).click();
    const body = (await sent).postDataJSON();
    expect(body).toMatchObject({ itemId: "bird", templateId: choice.id, actions: choice.actions });
    expect(body).not.toHaveProperty("request");
    await expect(page.getByRole("menu")).toHaveCount(0);
  }
  const review = page.getByRole("dialog", { name: "Review Prompt", exact: true });
  const prompt = review.getByRole("textbox", { name: "Prompt", exact: true });
  await expect(prompt).toHaveValue("A coastal bird");
  expect(queued).toEqual([]);
  await prompt.fill("A coastal bird on a rock");
  await review.getByRole("button", { name: "Generate", exact: true }).click();
  await expect(review).toBeHidden();
  await expect
    .poll(() => queued)
    .toEqual([
      expect.objectContaining({
        parentItemId: "bird",
        prompt: "A coastal bird on a rock",
        seed: 717,
      }),
    ]);
  await expect(suggest).toBeVisible();
});

test("Suggest can queue a variation of a library import without a job or prompt @shared", async ({
  page,
}) => {
  await fixtures(page);
  await serveDream(page, {
    library: [dreamItem("harbour", { dream: undefined, jobId: undefined, prompt: "" })],
  });
  const asked: any[] = [];
  await page.route("**/api/suggestions", (route) => {
    const body = route.request().postDataJSON();
    asked.push(body);
    return route.fulfill({
      json: {
        suggestions:
          body.surface === "viewer"
            ? [
                { label: "Closer Crop", request: "crop closer", prompt: "A tighter harbour view" },
                { label: "Earlier Light", request: "move to dawn", prompt: "A dawn harbour view" },
              ]
            : [{ action: "recreate", prompt: "A tighter harbour view", request: "crop closer" }],
      },
    });
  });
  await page.goto("/dream/library");
  const actions = page.getByRole("group", { name: "Dream Actions" });
  await expect(actions.getByRole("button").first()).toHaveAccessibleName("Undo");
  const suggest = actions.getByRole("button").last();
  await expect(suggest).toHaveAccessibleName("AI");
  await suggest.click();
  const submitted = page.waitForRequest(
    (request) =>
      request.method() === "POST" &&
      /\/api\/sessions\/[^/]+\/generations$/.test(new URL(request.url()).pathname),
  );
  await page.getByRole("menuitem", { name: "Closer Crop", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Custom Request", exact: true });
  await expect(editor.getByRole("textbox", { name: "Change", exact: true })).toHaveValue(
    "crop closer",
  );
  await editor.getByRole("button", { name: "Run", exact: true }).click();
  expect((await submitted).postDataJSON()).toMatchObject({
    parentItemId: "harbour",
    profileId: "image:test",
    prompt: "A tighter harbour view",
  });
  expect(asked).toContainEqual(
    expect.objectContaining({
      surface: "viewer",
      itemId: "harbour",
      fresh: false,
      savedOnly: true,
    }),
  );
  expect(asked.filter(({ surface }) => surface === "change")).toEqual([
    expect.objectContaining({ itemId: "harbour", request: "crop closer" }),
  ]);
  expect(asked.every(({ itemId, jobId }) => itemId === "harbour" && jobId === undefined)).toBe(
    true,
  );
});

test("Keep & Vary accepts a Dream card and stages four variations of one thing to compare", async ({
  page,
  isMobile,
}) => {
  const state = await fixtures(page);
  const dream = await serveDream(page, { unseen: [dreamItem("harbour"), dreamItem("next")] });
  const poses = ["Seated Low", "Mid Stride", "Arms Crossed", "Looking Back"].map((label) => ({
    action: "recreate",
    request: "pose",
    label,
    prompt: `A harbour keeper, ${label.toLowerCase()}`,
  }));
  await page.route("**/api/suggestions", (route) => {
    const body = route.request().postDataJSON();
    if (body.surface !== "change") return route.fallback();
    expect(body).toMatchObject({ itemId: "harbour", directions: ["pose"] });
    return route.fulfill({ json: { suggestions: poses } });
  });
  await page.goto("/dream");
  await page.getByRole("button", { name: "AI", exact: true }).click();
  const vary = page.getByRole("menuitem", { name: "Keep & Vary", exact: true });
  const pose = page.getByRole("menuitem", { name: "Vary Pose", exact: true });
  await vary.click();
  if (isMobile) {
    const back = page.getByRole("menuitem", { name: "Back", exact: true });
    await back.click();
    await expect(vary).toBeVisible();
    await vary.click();
  } else {
    // A desktop submenu must sit outside its parent so neither list covers the other.
    await expect
      .poll(async () => {
        const parent = await vary.boundingBox();
        const child = await pose.boundingBox();
        return Boolean(
          parent &&
          child &&
          (child.x >= parent.x + parent.width || child.x + child.width <= parent.x),
        );
      })
      .toBe(true);
  }
  await expect(page.getByRole("menuitem")).toContainText([
    "Vary Light",
    "Vary Outfit",
    "Vary Pose",
    "Vary Scene",
    "Vary Style",
    "Explore Three Directions",
  ]);
  await pose.click();
  const review = page.getByRole("dialog", { name: "Vary Pose", exact: true });
  await review.getByRole("button", { name: "Open Composer", exact: true }).click();
  await expect
    .poll(() => dream.requests.map(({ path }) => path))
    .toContain("/api/dream/harbour/keep");
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    poses[0].prompt,
  );
  await page
    .getByRole("group", { name: "Generation Actions", exact: true })
    .getByRole("button", { name: "Generate Images", exact: true })
    .click();
  await expect.poll(() => state.jobs.length).toBe(4);
  expect(state.jobs.map((job) => job.input.prompt)).toEqual(poses.map(({ prompt }) => prompt));
});

test("A video shows its recorded playback duration in Gallery and Dream", async ({ page }) => {
  const state = await fixtures(page);
  const video = dreamItem("duration-video", {
    type: "video",
    url: "/test-media/clip.mp4",
    prompt: "A joined clockmaker video",
    settings: { profileId: "video:test", duration: 5 },
    playbackDurationMs: 10460,
  });
  state.gallery.push({ ...video, dream: undefined });
  await serveDream(page, { unseen: [video] });
  await page.goto("/videos");
  const tile = page.getByRole("button", {
    name: "Open video: Joined Clockmaker Video",
    exact: true,
  });
  await expect(tile.getByText("10.5 s", { exact: true })).toBeVisible();
  await page.goto("/dream");
  await showMedia(page, "Videos");
  const caption = current(page).getByRole("group", { name: "Result Caption", exact: true });
  await expect(caption.getByText(/10\.5 s$/)).toBeVisible();
});

test("Dream video Suggestions can stage an extension from the current clip @shared", async ({
  page,
}) => {
  const state = await fixtures(page);
  const dream = await serveDream(page, {
    unseen: [
      dreamItem("dream-clip", {
        type: "video",
        url: "/test-media/clip.mp4",
        settings: {
          profileId: "video:test",
          referenceAssets: [{ assetId: "missing-start", slot: "reference" }],
        },
      }),
    ],
  });
  await page.goto("/dream");
  await showMedia(page, "Videos");
  await page.getByRole("button", { name: "AI", exact: true }).click();
  await page.getByRole("menuitem", { name: "Extend in Composer", exact: true }).click();
  await expect(page).toHaveURL(/\/videos$/);
  await expect
    .poll(() => state.referenceRequests.at(-1))
    .toEqual({ galleryItemId: "dream-clip", frame: "last" });
  await expect(page.getByRole("combobox", { name: "Model", exact: true })).toBeVisible();
  expect(state.jobs).toHaveLength(0);
  expect(dream.requests).toHaveLength(0);
});

test("Dream Library shows result details and preloads the next five Suggestions across pages @shared", async ({
  page,
}) => {
  await fixtures(page);
  const library = Array.from({ length: 7 }, (_, index) =>
    dreamItem(`review-${index}`, {
      dream: undefined,
      title: `Library Result ${index}`,
      settings: { profileName: "Archipelago", steps: 16 },
    }),
  );
  await serveDream(page, { library });
  const asked: string[] = [];
  await page.route("**/api/suggestions", (route) => {
    const { itemId, includeMenus, action, surface } = route.request().postDataJSON();
    if (surface === "composer") return route.fallback();
    asked.push(`${itemId}:${includeMenus ? "prepared" : action || surface}`);
    const suggestions = [
      {
        label: "Closer Crop",
        brief: "Fill the frame with the subject",
        request: "crop closer",
      },
    ];
    return route.fulfill({
      json: {
        suggestions,
        ...(includeMenus && {
          resultMenus: {
            viewer: suggestions,
            edit: suggestions,
            recreate: suggestions,
            animate: suggestions,
          },
        }),
      },
    });
  });
  await page.goto("/dream/library");
  const card = page.getByRole("group", { name: "Current Gallery Image", exact: true });
  await expect(card.getByText("Library Result 0", { exact: true })).toBeVisible();
  await expect(card.getByText(/^Archipelago( · |$)/)).toBeVisible();
  await expect(card.locator("time")).toHaveAttribute("datetime", stamp);
  const warmed = (count: number, visited: number) =>
    [
      ...library.slice(0, count).map(({ id }) => `${id}:viewer`),
      ...library.slice(0, visited).map(({ id }) => `${id}:prepared`),
    ].sort();
  await expect.poll(() => [...asked].sort()).toEqual(warmed(6, 1));
  expect(asked.slice(0, 2)).toEqual(["review-0:viewer", "review-1:viewer"]);

  await card.getByRole("button", { name: "View", exact: true }).click();
  const preview = page.getByRole("dialog", { name: "Generation", exact: true });
  const header = preview.getByRole("group", { name: "Viewer Header", exact: true });
  const caption = preview.getByRole("group", { name: "Result Caption", exact: true });
  await expect(header.getByText("Library Result 0", { exact: true })).toBeVisible();
  await expect(header.getByText(/^Archipelago( · |$)/)).toBeVisible();
  await expect(header.locator("time")).toHaveAttribute("datetime", stamp);
  await expect(caption).toHaveCount(0);
  await preview.getByRole("button", { name: "Accept", exact: true }).click();

  await expect(header.getByText("Library Result 1", { exact: true })).toBeVisible();
  await expect(caption).toHaveCount(0);
  await expect.poll(() => [...asked].sort()).toEqual(warmed(7, 2));
  await preview.getByRole("button", { name: "AI", exact: true }).click();
  await expect(
    page.getByRole("menuitem", { name: "Closer Crop", exact: true }),
  ).toHaveAccessibleDescription("Fill the frame with the subject");
  expect([...asked].sort()).toEqual(warmed(7, 2));
});

test("Undo steps back through Pass, Super Like and Accept @shared", async ({ page }) => {
  await fixtures(page);
  const dream = await serveDream(page, {
    unseen: ["one", "two", "three", "four"].map((id) => dreamItem(id)),
  });
  await page.goto("/dream");
  const bar = page.getByRole("group", { name: "Dream Actions" });
  const undo = page.getByRole("button", { name: "Undo", exact: true });
  for (const [name, next] of [
    ["Pass", "two"],
    ["Super Like", "three"],
    ["Accept", "four"],
  ]) {
    await bar.getByRole("button", { name, exact: true }).click();
    await expect(current(page).getByRole("img", { name: `Dream prompt ${next}` })).toBeVisible();
  }
  // Each Undo brings back the card before, newest first, until nothing is left to undo.
  for (const back of ["three", "two", "one"]) {
    await undo.click();
    await expect(current(page).getByRole("img", { name: `Dream prompt ${back}` })).toBeVisible();
  }
  await expect(undo).toBeDisabled();
  const sent = () =>
    dream.requests.map((request) => `${request.path} ${JSON.stringify(request.body)}`);
  await expect
    .poll(sent)
    .toEqual([
      `/api/dream/pass {"ids":["one"],"reason":"skip"}`,
      "/api/dream/two/super-like {}",
      "/api/dream/three/keep {}",
      `/api/dream/undo {"ids":["three"]}`,
      `/api/dream/undo {"ids":["two"],"rating":null}`,
      `/api/dream/undo {"ids":["one"]}`,
    ]);
});

test("Holding Pass opens the Pass Reason menu at the press point", async ({
  page,
  browserName,
  isMobile,
}) => {
  await fixtures(page);
  const dream = await serveDream(page, { unseen: ["one", "two"].map((id) => dreamItem(id)) });
  await page.goto("/dream");
  const pass = (await page
    .getByRole("group", { name: "Dream Actions" })
    .getByRole("button", { name: "Pass", exact: true })
    .boundingBox())!;
  const x = pass.x + pass.width / 2;
  const y = pass.y + pass.height / 2;
  const menu = page.getByRole("menu", { name: "Pass Reason", exact: true });
  const touch =
    isMobile && browserName === "chromium" ? await page.context().newCDPSession(page) : undefined;
  if (touch) {
    await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  } else {
    await page.mouse.move(x, y);
    await page.mouse.down();
  }
  try {
    await expect(menu).toBeVisible();
    await expect
      .poll(async () => {
        const box = (await menu.boundingBox())!;
        return Math.min(Math.abs(box.y - y), Math.abs(box.y + box.height - y));
      })
      .toBeLessThan(18);
  } finally {
    if (touch) {
      await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await touch.detach();
    } else {
      await page.mouse.up();
    }
  }
  expect(dream.requests).toEqual([]);
  await confirmPass(page, "Glitch");
  await expect(current(page).getByRole("img", { name: "Dream prompt two" })).toBeVisible();
  await expect.poll(() => dream.requests.at(-1)?.body).toEqual({ ids: ["one"], reason: "glitch" });
});

test("Projects show what is new in each since the last visit, and the viewer judges it", async ({
  page,
  isMobile,
}) => {
  await fixtures(page);
  const constraints = { profiles: [], aspects: [], resolutions: [], loras: [], ranges: {} };
  const brief = { description: "", styles: "", avoid: "" };
  const result = (id: string, projectId: string, createdAt: string) =>
    dreamItem(id, { createdAt, dream: { ...dreamItem(id).dream, projectId } });
  const dream = await serveDream(page, {
    since: "2026-10-22T00:00:00.000Z",
    projects: [
      { id: "city", name: "City", brief, constraints },
      { id: "beach", name: "Beach", brief, constraints },
    ],
    unseen: [
      result("shore", "beach", "2026-10-23T00:00:00.000Z"),
      result("wave", "beach", "2026-10-24T00:00:00.000Z"),
      result("street", "city", "2026-10-20T00:00:00.000Z"),
      dreamItem("loose"),
    ],
  });
  await page.goto("/dream");
  // The view menu always shows what waits, both kinds.
  await expect(
    page.getByRole("button", { name: "Dream View", exact: true }),
  ).toHaveAccessibleDescription("4 images and 0 videos waiting");
  await showView(page, "Projects");
  await expect(
    page
      .getByRole("group", { name: "Dream Toolbar", exact: true })
      .getByRole("button", { name: "New Project", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("region", { name: /^(Beach|City)$/ }).first()).toHaveAccessibleName(
    "Beach",
  );
  const beach = page.getByRole("region", { name: "Beach", exact: true });
  await expect(beach.getByText("2 New", { exact: true })).toBeVisible();
  // Newest first.
  const views = beach.getByRole("button", { name: /^View / });
  await expect(views.first()).toHaveAccessibleName("View Dream prompt wave");
  const city = page.getByRole("region", { name: "City", exact: true });
  await expect(city.getByRole("button", { name: "View Dream prompt street" })).toBeVisible();
  await expect(city.getByText(/ New$/)).toHaveCount(0);

  // The viewer has every choice and moves on to the next result after a verdict.
  await views.first().click();
  const viewer = page.getByRole("dialog");
  await expect(viewer.getByRole("button", { name: "Generation Details" })).toBeFocused();
  if (!isMobile)
    await expect(
      viewer.getByRole("group", { name: "Dream Actions" }).getByRole("button"),
    ).toHaveText(["Animate", "Edit", "Recreate", "Pass", "Super Like", "Accept"]);
  await dreamAction(page, "Accept");
  await expect(viewer.getByRole("img", { name: "Dream prompt shore" })).toBeVisible();
  await dreamAction(page, "Pass");
  await expect(viewer.getByRole("img", { name: "Dream prompt street" })).toBeVisible();
  await dreamAction(page, "Super Like");
  await expect(viewer).toBeHidden();
  await expect(beach.getByText(/ New$/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^View Dream prompt/ })).toHaveCount(0);
  expect(verdicts(dream)).toEqual([
    "POST /api/dream/wave/keep",
    "POST /api/dream/shore/discard",
    "POST /api/gallery/favorite",
  ]);
});

test("On a phone held sideways, a deck card's caption stands beside its media", async ({
  page,
}, testInfo) => {
  test.skip(!testInfo.project.use.isMobile, "Only touch screens hold a phone sideways.");
  await fixtures(page);
  await serveDream(page, { library: [dreamItem("one", { dream: undefined })] });
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto("/dream/library");
  await expect(page.locator(":root")).toHaveAttribute("data-phone", "sideways");
  const current = page.getByRole("group", { name: "Current Gallery Image", exact: true });
  const card = (await current.boundingBox())!;
  const caption = (await current.getByText("Dream prompt one").boundingBox())!;
  expect(caption.x).toBeGreaterThan(card.x + card.width / 2);
  await expect(
    current.getByRole("img", { name: "Dream prompt one" }).locator(".."),
  ).not.toHaveAttribute("data-align-top");
  const like = (await page.getByRole("button", { name: "Super Like", exact: true }).boundingBox())!;
  expect(like.y + like.height).toBeLessThanOrEqual(390);
});

test("Dream explains itself while off and saves its settings in Settings @shared", async ({
  page,
}) => {
  await fixtures(page);
  const dream = await serveDream(page, { enabled: false, uncensoredAvailable: true });
  await page.goto("/dream");
  await expect(page.getByText("Dream is off.", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Turn On", exact: true }).click();
  await expect(page.getByText("Nothing new yet.", { exact: true })).toBeVisible();
  await expect(
    page.getByText("Dream works when the queue is free.", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("12/200 images · 1/100 videos today", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Pause Dream", exact: true }).click();
  await expect(page.getByText("Dream is paused.", { exact: true })).toBeVisible();
  expect(dream.settings.paused).toBe(true);

  await page.goto("/settings#dream");
  const settings = page.getByRole("region", { name: "Settings: Dream", exact: true });
  const reuse = settings.getByRole("switch", { name: "Run on Loaded Model", exact: true });
  await expect(reuse).toBeChecked();
  await reuse.click({ force: true });
  await expect.poll(() => dream.settings.useLoadedProfile).toBe(false);
  const imagesGroup = settings.getByRole("region", { name: "Images", exact: true });
  const videosGroup = settings.getByRole("region", { name: "Videos", exact: true });
  const videos = videosGroup.getByRole("switch", { name: "Enable Dream Videos", exact: true });
  const videoAmount = videosGroup.getByRole("textbox", { name: "Daily Videos", exact: true });
  await expect(videoAmount).toBeEnabled();
  await videos.click({ force: true });
  await expect(videos).not.toBeChecked();
  await expect(videoAmount).toBeDisabled();
  const images = imagesGroup.getByRole("textbox", { name: "Daily Images", exact: true });
  await images.fill("180");
  await images.press("Enter");
  await expect.poll(() => dream.settings.dailyImages).toBe(180);
  await expect(settings.getByRole("switch", { name: "Uncensored", exact: true })).toBeVisible();
  await expect
    .poll(() => dream.requests.map((request) => request.body))
    .toEqual([
      { enabled: true },
      { paused: true },
      { useLoadedProfile: false },
      { videos: false },
      { dailyImages: 180 },
    ]);
  await imagesGroup
    .getByRole("switch", { name: "Enable Dream Images", exact: true })
    .click({ force: true });
  await expect(images).toBeDisabled();
  await expect.poll(() => dream.settings.images).toBe(false);
});

test("Dream displays allocations and resets the exhausted kind from its toolbar @shared", async ({
  page,
}) => {
  await fixtures(page);
  const dream = await serveDream(page);
  Object.assign(dream.settings, { dailyImages: 12, dailyVideos: 4 });
  await page.goto("/dream");
  const status = page.getByRole("button", { name: "Dream Allocation", exact: true });
  await status.click();
  const allocation = page.getByRole("dialog", { name: "Daily Dream Allocation", exact: true });
  await expect(allocation.getByRole("progressbar", { name: "Images Allocation" })).toHaveAttribute(
    "aria-valuenow",
    "100",
  );
  await expect(allocation.getByRole("progressbar", { name: "Videos Allocation" })).toHaveAttribute(
    "aria-valuenow",
    "25",
  );
  await allocation.getByRole("button", { name: "Reset Image Limit", exact: true }).click();
  await expect(status).toBeHidden();
  expect(dream.requests.at(-1)).toEqual({
    method: "POST",
    path: "/api/dream/reset-limit",
    body: { kind: "image" },
  });
});

test("Dream settings an administrator forces stay locked for the account @shared", async ({
  page,
}) => {
  await fixtures(page);
  await serveDream(page, {
    enabled: false,
    uncensoredAvailable: true,
    locked: ["enabled"],
  });
  await page.goto("/dream");
  await expect(page.getByText("Dream is off.", { exact: true })).toBeVisible();
  await expect(page.getByText("Set by an administrator.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Turn On", exact: true })).toHaveCount(0);
  await page.goto("/settings#dream");
  const settings = page.getByRole("region", { name: "Settings: Dream", exact: true });
  await expect(settings.getByRole("switch", { name: "Dream", exact: true })).toBeDisabled();
  await expect(settings.getByRole("switch", { name: "Uncensored", exact: true })).toBeEnabled();
});

test("Dream shows an enforced ceiling after a personal reset @shared", async ({ page }) => {
  await fixtures(page);
  const dream = await serveDream(page);
  dream.settings.dailyImages = 10;
  Object.assign(dream.limits, { hardCeiling: true, dailyImages: 12 });
  dream.usage = { images: 2, videos: 1 };
  dream.admitted = dream.today;
  await page.goto("/dream");
  await page.getByRole("button", { name: "Dream Allocation", exact: true }).click();
  const allocation = page.getByRole("dialog", { name: "Daily Dream Allocation", exact: true });
  await expect(allocation.getByText("Administrator's daily ceiling reached.")).toBeVisible();
  await expect(allocation.getByRole("button", { name: "Reset Image Limit" })).toHaveCount(0);
});

test("An empty disabled video deck counts no held results, then counts verdicts and Undo", async ({
  page,
  isMobile,
}) => {
  await fixtures(page);
  if (isMobile) await page.setViewportSize({ width: 320, height: 720 });
  await serveDream(page, { enabled: false, unseen: [dreamItem("held-video", { type: "video" })] });
  let releaseKeep!: () => void;
  const keep = new Promise<void>((resolve) => (releaseKeep = resolve));
  await page.route("**/api/dream/held-video/keep", async (route) => {
    await keep;
    await route.fallback();
  });
  await page.goto("/dream");
  await showMedia(page, "Videos");
  const view = page.getByRole("button", { name: "Dream View", exact: true });
  await expect(page.getByText("Dream is off.", { exact: true })).toBeVisible();
  await expect(view).toHaveAccessibleDescription("0 images and 0 videos waiting");
  await page.getByRole("button", { name: "Turn On", exact: true }).click();
  await expect(current(page)).toBeVisible();
  await expect(view).toHaveAccessibleDescription("0 images and 1 video waiting");
  const card = current(page);
  const actions = page.getByRole("group", { name: "Dream Actions" });
  if (isMobile) {
    const media = (await page.getByLabel("Dream Media", { exact: true }).boundingBox())!;
    const header = (await view.boundingBox())!;
    const preview = (await card.getByRole("button", { name: "View", exact: true }).boundingBox())!;
    const sound = (await card.getByRole("button", { name: "Mute", exact: true }).boundingBox())!;
    const cardBox = (await card.boundingBox())!;
    expect(media.y).toBeLessThan(header.y + header.height);
    expect(media.x).toBeGreaterThanOrEqual(header.x + header.width);
    expect(preview.y).toBeLessThan(sound.y);
    expect(sound.x + sound.width).toBeGreaterThan(cardBox.x + cardBox.width * 0.75);
    expect(sound.y + sound.height).toBeGreaterThan(cardBox.y + cardBox.height * 0.75);
    expect((await actions.boundingBox())!.y).toBeGreaterThanOrEqual(cardBox.y + cardBox.height);
  }
  await actions.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(view).toHaveAccessibleDescription("0 images and 0 videos waiting");
  releaseKeep();
  const undo = actions.getByRole("button", { name: "Undo", exact: true });
  await expect(undo).toBeInViewport();
  await undo.click();
  await expect(view).toHaveAccessibleDescription("0 images and 1 video waiting");
  await expect(current(page)).toBeVisible();
});

test("Library Review stays available while Dream is off @shared", async ({ page }) => {
  await fixtures(page);
  await serveDream(page, {
    enabled: false,
    unseen: [dreamItem("fox")],
    library: [dreamItem("library-image", { dream: undefined, title: "Library Image" })],
  });
  await page.goto("/dream");
  await expect(page.getByText("Dream is off.", { exact: true })).toBeVisible();
  await showView(page, "Library Review");
  const card = page.getByRole("group", { name: "Current Gallery Image", exact: true });
  await expect(card.getByText("Library Image", { exact: true })).toBeVisible();
});

test("Settings › Taste shows what Studio learnt and saves the person's own taste separately", async ({
  page,
}, testInfo) => {
  await fixtures(page);
  const dream = await serveDream(page, {
    taste: {
      likes: ["misty harbours", "foxes in snow"],
      styles: ["film grain"],
      avoid: ["crowds"],
      note: "Quiet coastal scenes in soft, misty light.",
      shapes: ["0.67"],
      signals: 40,
      writer: true,
      preferences: { favourites: { models: ["image:test"] } },
    },
  });
  await page.route("**/api/taste/refresh", (route) =>
    route.fulfill({
      json: {
        learnt: {
          likes: ["misty harbours", "foxes in snow"],
          avoid: ["crowds"],
          styles: ["film grain"],
          note: "Still harbours in soft light.",
          shapes: ["0.67"],
          models: [],
          loras: [],
          tags: [],
        },
        loraScores: [],
        preferences: { favourites: { models: ["image:test"] } },
        updatedAt: stamp,
        signals: 40,
        writer: true,
      },
    }),
  );
  await page.goto("/settings#taste");
  const learnt = page.getByRole("region", { name: "Learnt From Your Ratings", exact: true });
  await expect(learnt.getByText("Quiet coastal scenes in soft, misty light.")).toBeVisible();
  await expect(learnt.getByText("40 Recent Signals", { exact: true })).toBeVisible();
  await expect(learnt.getByRole("button", { name: "Portrait 2:3", exact: true })).toBeHidden();
  await page.getByRole("button", { name: "Refresh Taste Summary", exact: true }).click();
  await expect(learnt.getByText("Still harbours in soft light.", { exact: true })).toBeVisible();
  await learnt.getByRole("button", { name: "Show Details", exact: true }).click();
  await expect(learnt.getByRole("button", { name: "Portrait 2:3", exact: true })).toBeVisible();
  const mine = page.getByRole("region", { name: "Preferences", exact: true });
  await expect(mine.getByText("Model: Image Quality", { exact: true })).toBeVisible();

  // Learnt words are steered from their menus: Prefer Less appears under the matching preference until removed.
  await learnt.getByRole("button", { name: "foxes in snow", exact: true }).click();
  await page.getByRole("menuitem", { name: "Prefer Less", exact: true }).click();
  await expect
    .poll(() => dream.requests.at(-1)?.body)
    .toEqual({
      preferences: {
        favourites: { models: ["image:test"], words: [] },
        less: { words: ["foxes in snow"] },
      },
    });
  await mine
    .getByRole("button", { name: "Remove Word: foxes in snow from Prefer Less", exact: true })
    .click();
  await expect.poll(() => dream.requests.at(-1)?.body?.preferences.less).toEqual({ words: [] });
  await learnt.getByRole("button", { name: "crowds", exact: true }).click();
  await page.getByRole("menuitem", { name: "Add to Exclusions", exact: true }).click();
  await expect.poll(() => dream.requests.at(-1)?.body?.preferences.exclusions).toEqual(["crowds"]);
  await expect(mine.getByText("crowds", { exact: true })).toBeVisible();

  // The preference note is saved from its dialog.
  await mine.getByRole("button", { name: "Edit Taste Notes", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Edit Taste Notes", exact: true });
  const text = "Photographic, natural light.";
  await fillBox(editor, "Taste Notes", text, Boolean(testInfo.project.use.isMobile));
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => dream.requests.at(-1)?.body).toEqual({ preferences: { prefer: text } });
  await expect(editor).toBeHidden();
  await expect(mine.getByText(text, { exact: true })).toBeVisible();

  const chat = page.getByRole("region", { name: "Chat Context", exact: true });
  await chat.getByRole("button", { name: "Manage Chat Notes", exact: true }).click();
  const notes = page.getByRole("dialog", { name: "Chat Notes", exact: true });
  await expect(notes.getByText("No chat notes.", { exact: true })).toBeVisible();
  await notes.getByRole("button", { name: "Done", exact: true }).click();
  await expect(notes).toBeHidden();

  let cleared = false;
  await page.route("**/api/chat-choices", (route) => {
    if (route.request().method() === "DELETE") cleared = true;
    return route.fulfill({
      json: {
        chats: cleared
          ? []
          : [{ chat: "one", title: "One Chat", image: { tier: "turbo" }, count: 2, at: stamp }],
      },
    });
  });
  await chat.getByRole("button", { name: "Manage Chat Choices", exact: true }).click();
  const choices = page.getByRole("dialog", { name: "Chat Choices", exact: true });
  // A kept speed leaves the model to Studio.
  await expect(
    choices.getByText(/^Images: any Super Fast model · 2 of each prompt · /),
  ).toBeVisible();
  await choices.getByRole("button", { name: "Clear All", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Clear All Chat Choices", exact: true });
  await confirm.getByRole("button", { name: "Clear All", exact: true }).click();
  await expect(choices.getByText("No chat choices.", { exact: true })).toBeVisible();
  await choices.getByRole("button", { name: "Done", exact: true }).click();

  const danger = page.getByRole("region", { name: "Danger Zone", exact: true });
  await danger.getByRole("button", { name: "Clear", exact: true }).scrollIntoViewIfNeeded();
  await danger.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "Clear Taste Profile", exact: true }),
  ).toBeVisible();
});

test("Use My Taste In switches an area at once and says what it changes @shared", async ({
  page,
}) => {
  await fixtures(page);
  await serveDream(page);
  await page.goto("/settings#taste");
  const areas = page.getByRole("region", { name: "Use My Taste In", exact: true });
  const writing = areas.getByRole("switch", { name: "Use My Taste in Prompt Writing" });
  await expect(writing).not.toBeChecked();
  await expect(areas.getByRole("switch", { name: "Use My Taste in Dream" })).toBeChecked();
  await expect(areas.getByText(/^Applies to Improve Prompt and Animate\./)).toBeVisible();
  const saved = page.waitForRequest(
    (request) => request.url().endsWith("/api/preferences") && request.method() === "PATCH",
  );
  await writing.dispatchEvent("click");
  expect((await saved).postDataJSON().tasteAreas.writing).toEqual({ taste: true, guidance: "" });
  await expect(writing).toBeChecked();
});

test("Taste shows keep rates by model and tag kind, and marks values from their rows", async ({
  page,
}) => {
  await fixtures(page);
  const dream = await serveDream(page, {
    taste: {
      likes: ["misty harbours"],
      models: ["image:test"],
      tags: ["red dress"],
    },
    keepRates: {
      profiles: { "image:test": { kept: 19, total: 30 }, "image:fast": { kept: 9, total: 10 } },
      loras: {},
      tags: {
        "red dress": { kept: 6, total: 10 },
        "golden light": { kept: 8, total: 10 },
        beach: { kept: 2, total: 12 },
        fox: { kept: 1, total: 3 },
      },
    },
  });
  await page.goto("/settings#taste");
  await page.getByRole("button", { name: "Show Details", exact: true }).click();
  const table = (name: string) => page.getByRole("table", { name, exact: true });
  const row = (name: string, value: string) =>
    table(name).getByRole("row", { name: value, exact: true });
  await expect(row("Models", "Image Fast")).toContainText("90% of 10");
  await expect(row("Models", "Image Quality")).toContainText("63% of 30");
  await expect(row("Outfits", "red dress")).toContainText("60% of 10");
  await expect(row("Colours", "golden light")).toContainText("80% of 10");
  await expect(row("Scenes", "beach")).toContainText("17% of 12");
  // Three verdicts are too few to say.
  await expect(table("Tags")).toHaveCount(0);
  await row("Colours", "golden light")
    .getByRole("button", { name: "Actions for golden light", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Add to Favourites", exact: true }).click();
  await expect
    .poll(() => dream.requests.at(-1)?.body)
    .toEqual({
      preferences: { favourites: { tags: ["golden light"] }, less: { tags: [] } },
    });
  await expect(row("Colours", "golden light")).toHaveCount(0);
  await expect(
    page
      .getByRole("region", { name: "Preferences", exact: true })
      .getByText("Tag: golden light", { exact: true }),
  ).toBeVisible();
  // Exclusions are for words and tags; a model can only be a favourite or less of.
  await row("Models", "Image Quality")
    .getByRole("button", { name: "Actions for Image Quality", exact: true })
    .click();
  await expect(page.getByRole("menuitem", { name: "Add to Exclusions", exact: true })).toHaveCount(
    0,
  );
});

test("Dream navigation orders its views and History shows retained activity and available result links", async ({
  page,
}) => {
  await fixtures(page);
  await serveDream(page, {
    history: [
      {
        at: stamp,
        action: "Chose Both",
        question: "Which Steps?",
        answer: "both 20 Steps and 40 Steps",
        item: { id: "a", title: "Fox A", media: "image" },
        other: { title: "Unavailable Fox B", media: "image" },
      },
      {
        at: "2026-10-22T12:00:00.000Z",
        action: "Accepted",
        item: { title: "Older Fox", media: "image" },
      },
    ],
  });
  await page.goto("/dream");
  await page.getByRole("button", { name: "Dream View", exact: true }).click();
  await expect(page.getByRole("menuitem")).toHaveText([
    "Dream",
    "Library Review",
    "Projects",
    "This Week",
    "Discards",
    "History",
  ]);
  await page.getByRole("menuitem", { name: "History", exact: true }).click();
  await expect(page).toHaveURL(/\/dream\/history$/);
  const history = page.getByRole("table", { name: "Dream History" });
  await expect(history).toBeVisible();
  await expect(history.getByRole("link", { name: "Fox A", exact: true })).toHaveAttribute(
    "href",
    "/images/a",
  );
  await expect(history.getByText("Unavailable Fox B", { exact: true })).toBeVisible();
  await expect(history.getByText("both 20 Steps and 40 Steps", { exact: true })).toBeVisible();
  await page.reload();
  await expect(history).toBeVisible();
  await showView(page, "Dream");
  await expect(page).toHaveURL(/\/dream$/);
});

test("Dream settings explain why Dream can't run @shared", async ({ page }) => {
  await fixtures(page);
  await serveDream(page, { reason: "The text model is offline.", unseen: [dreamItem("fox")] });
  await page.goto("/dream");
  await expect(current(page)).toBeVisible();
  await expect(page.getByText("The text model is offline.")).toHaveCount(0);
  await page.goto("/settings#dream");
  await expect(
    page
      .getByRole("region", { name: "Settings: Dream", exact: true })
      .getByRole("status", { name: "Dream Status" }),
  ).toContainText("The text model is offline.");
});

test("An empty Dream deck says why nothing is new @shared", async ({ page }) => {
  await fixtures(page);
  await serveDream(page, { reason: "The prompt assistant is not configured." });
  await page.goto("/dream");
  await expect(page.getByText("Nothing new yet.", { exact: true })).toBeVisible();
  await expect(
    page.getByText("The prompt assistant is not configured.", { exact: true }),
  ).toBeVisible();
});

test("Dream Set Animate uses the cover or the member shown without a verdict", async ({ page }) => {
  const state = await fixtures(page);
  const instruction = "A steady dolly forward.";
  await page.route("**/api/suggestions", (route) => {
    const body = route.request().postDataJSON();
    if (body.surface !== "animate") return route.fallback();
    expect(body.savedOnly).toBe(true);
    return route.fulfill({
      json: { suggestions: [{ label: "Steady Dolly", request: instruction }] },
    });
  });
  const member = (id: string, index: number) =>
    dreamItem(id, { resultSet: { id: "night-out", index, title: "Night Out", source: "dream" } });
  const dream = await serveDream(page, { unseen: [member("cover", 0), member("middle", 1)] });
  await page.goto("/dream");
  const deckActions = page.getByRole("group", { name: "Dream Actions", exact: true });
  const queue = async (actions: Locator, source: string) => {
    await actions.getByRole("button", { name: "Animate", exact: true }).click();
    if (source === "middle") {
      await expandAssistantMenu(page.getByRole("menu").first(), "Suggestions");
      await page.getByRole("menuitem", { name: "Steady Dolly", exact: true }).click();
    } else {
      await page.getByRole("menuitem", { name: "Motion Prompt…", exact: true }).click();
    }
    const dialog = page.getByRole("dialog", { name: "Motion Prompt", exact: true });
    const prompt = dialog.getByRole("textbox", { name: "Prompt", exact: true });
    if (source === "middle") await expect(prompt).toHaveValue(instruction);
    else await prompt.fill(instruction);
    await dialog.getByRole("button", { name: "Animate", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect
      .poll(() => state.jobs.at(-1)?.input)
      .toMatchObject({
        kind: "video",
        parentItemId: source,
        prompt: "A steady dolly forward.",
        referenceAssets: [{ assetId: `asset-${source}` }],
      });
  };
  await queue(deckActions, "cover");
  await page.getByRole("button", { name: "View Set (2)", exact: true }).click();
  const viewer = page.getByRole("dialog", { name: "Generation", exact: true });
  await viewer.getByRole("radio", { name: "2", exact: true }).press("Space");
  const active = viewer.getByRole("region", { name: "Result 2", exact: true });
  await expect(active).toBeVisible();
  await queue(viewer.getByRole("group", { name: "Dream Actions", exact: true }), "middle");
  await expect(active).toBeVisible();
  expect(verdicts(dream)).toEqual([]);
});

test("Liking an expanded Dream Set rates the shown member and keeps the set", async ({ page }) => {
  await fixtures(page);
  const member = (id: string, index: number) =>
    dreamItem(id, {
      resultSet: { id: "night-out", index, title: "Night Out", source: "dream" },
    });
  const dream = await serveDream(page, {
    unseen: [
      member("last", 2),
      member("cover", 0),
      member("middle", 1),
      dreamItem("standalone", { createdAt: "2020-01-01T00:00:00.000Z" }),
    ],
  });
  await page.goto("/dream");
  const set = page.getByRole("group", { name: "Night Out", exact: true });
  await expect(set.getByRole("img", { name: "Dream prompt cover", exact: true })).toBeVisible();
  await set.getByRole("button", { name: "View Set (3)", exact: true }).click();
  const preview = page.getByRole("dialog");
  await expect(
    preview.getByRole("button", { name: "Change Image Zoom", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Digit0");
  await expect
    .poll(async () => {
      const controls = await preview
        .getByRole("group", { name: "Image Zoom", exact: true })
        .boundingBox();
      const picker = await preview.locator('[aria-label="Set Results"]').boundingBox();
      return !!controls && !!picker && controls.y + controls.height <= picker.y;
    })
    .toBe(true);
  const third = preview.getByRole("radio", { name: "3", exact: true });
  await third.press("Space");
  await preview.getByRole("button", { name: "Deny This Image", exact: true }).click();
  await preview.getByRole("button", { name: "Close Generation", exact: true }).click();
  await set.getByRole("button", { name: "View Set (3)", exact: true }).click();
  await third.press("Space");
  await expect(
    preview.getByRole("button", { name: "Deny This Image", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await preview.getByRole("radio", { name: "2", exact: true }).press("Space");
  await expect(preview.getByRole("region", { name: "Result 2", exact: true })).toBeVisible();
  const actions = preview.getByRole("group", { name: "Dream Actions", exact: true });
  await actions.getByRole("button", { name: "Super Like", exact: true }).click();
  await expect(
    preview.getByRole("img", { name: "Dream prompt standalone", exact: true }),
  ).toBeVisible();
  await expect
    .poll(() => dream.requests.at(-1)?.body)
    .toEqual({
      ids: ["cover", "middle", "last"],
      verdict: "like",
      likedId: "middle",
      overrides: { last: "discard" },
    });
  expect(dream.known.get("middle")?.rating).toBe("liked");
  expect(dream.known.get("cover")?.rating).toBeUndefined();
  expect(dream.known.get("last")?.rating).toBe("disliked");
  await actions.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(preview.getByRole("img", { name: "Dream prompt cover", exact: true })).toBeVisible();
  await expect
    .poll(() => dream.requests.at(-1)?.body)
    .toEqual({
      ids: ["cover", "middle", "last"],
      setId: "night-out",
    });
  await expect.poll(() => dream.known.get("middle")?.rating).toBeUndefined();
  await expect.poll(() => dream.known.get("last")?.rating).toBeUndefined();
});

test("A Dream comparison asks its question and answers with swipes, keys and buttons", async ({
  page,
}) => {
  await fixtures(page);
  const side = (id: string, pair: string, index: 0 | 1, label: string) =>
    dreamItem(id, {
      dream: {
        prompt: "Dream prompt fox",
        why: "",
        at: "",
        state: "unseen",
        pair: { id: pair, side: index, question: "Which Steps?", label },
      },
    });
  const dream = await serveDream(page, {
    unseen: [
      side("p1a", "one", 0, "20 Steps"),
      side("p1b", "one", 1, "40 Steps"),
      side("p2a", "two", 0, "20 Steps"),
      side("p2b", "two", 1, "40 Steps"),
      side("p3b", "three", 1, "Guidance 5"),
      side("p3a", "three", 0, "Guidance 3"),
    ],
  });
  await page.goto("/dream");
  const pair = page.getByRole("group", { name: "Which Steps?", exact: true });
  await expect(pair).toContainText("A · 20 Steps");
  await expect(pair).toContainText("B · 40 Steps");
  await expectActions(page.getByRole("group", { name: "Comparison Answers" }), [
    "Undo",
    "Report",
    "Pass",
    "A",
    "B",
    "Accept",
    "Animate",
    "AI",
  ]);

  // A side opens in the preview; closing it returns to the same comparison.
  await pair.getByRole("button", { name: "View B · 40 Steps", exact: true }).click();
  const viewer = page.getByRole("dialog");
  const answers = viewer.getByRole("group", { name: "Dream Actions" });
  for (const name of ["Pass", "Super Like", "Accept", "AI"])
    await expect(answers.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 });
  await expect(viewer.getByRole("button", { name: "Close Generation" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();
  await expect(pair).toContainText("A · 20 Steps");

  // A drag left passes both, and the right arrow accepts both.
  const box = (await pair.boundingBox())!;
  const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(centre.x, centre.y);
  await page.mouse.down();
  await page.mouse.move(centre.x - box.width / 2, centre.y + 10, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => dream.requests.length).toBe(1);
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => dream.requests.length).toBe(2);
  const third = page.getByRole("group", { name: "Which Steps?", exact: true });
  await expect(third).toContainText("Guidance 3");
  // Fullscreen accepts the shown side; Undo puts the pair back.
  await third.getByRole("button", { name: "View A · Guidance 3", exact: true }).click();
  expect(dream.requests.length).toBe(2);
  await viewer.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(page.getByText("Nothing new yet.", { exact: true })).toBeVisible();
  // Undo remains available when the deck is empty.
  const undo = page.getByRole("button", { name: "Undo", exact: true });
  await expect(
    page.getByRole("group", { name: "Dream Actions" }).getByRole("button", { name: "Undo" }),
  ).toBeEnabled();
  await undo.click();
  await expect(third).toContainText("Guidance 3");
  await third.getByRole("button", { name: "View A · Guidance 3", exact: true }).click();
  await viewer.getByRole("button", { name: "Comparison Actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Accept Both", exact: true }).click();
  await expect(page.getByText("Nothing new yet.", { exact: true })).toBeVisible();
  await expect
    .poll(() => dream.requests.map((request) => `${request.path} ${JSON.stringify(request.body)}`))
    .toEqual([
      '/api/dream/pass {"ids":["p1a","p1b"],"reason":"skip"}',
      '/api/dream/pairs/two/answer {"answer":"both"}',
      '/api/dream/pairs/three/answer {"answer":"a"}',
      '/api/dream/undo {"ids":["p3a","p3b"]}',
      '/api/dream/pairs/three/answer {"answer":"both"}',
    ]);
});

test("A three-way comparison fits a small phone and can accept the selected side", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await fixtures(page);
  const dream = await serveDream(page, {
    unseen: [2, 0, 1].map((side) => {
      const item = dreamItem(`side-${side}`);
      return {
        ...item,
        dream: {
          ...item.dream,
          pair: {
            id: "three",
            size: 3,
            side,
            question: "Which Style?",
            label: ["Plain", "Soft", "Bold"][side],
          },
        },
      };
    }),
  });
  await page.goto("/dream");
  const card = page.getByRole("group", { name: "Which Style?", exact: true });
  const actions = page.getByRole("group", { name: "Comparison Answers" });
  await expectActions(actions, [
    "Undo",
    "Report",
    "Pass",
    "A",
    "B",
    "C",
    "Accept",
    "Animate",
    "AI",
  ]);
  await drag(page, card, 140);
  await expect.poll(() => dream.requests[0]?.body).toEqual({ answer: "both" });
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(card).toBeVisible();
  await expect.poll(() => dream.requests[1]?.body).toEqual({ ids: ["side-0", "side-1", "side-2"] });
  await card.getByRole("button", { name: "View C · Bold", exact: true }).click();
  const preview = page.getByRole("dialog", { name: "Generation", exact: true });
  const previewActions = preview.getByRole("group", { name: "Dream Actions" });
  for (const name of ["Undo", "Report", "Pass", "Super Like", "Accept", "Animate", "AI"])
    await expect(previewActions.getByRole("button", { name, exact: true })).toBeInViewport({
      ratio: 1,
    });
  // The verdicts keep one row; the supporting controls may take a quieter row beneath.
  await expect
    .poll(() =>
      previewActions
        .locator("[aria-label='Pass'], [aria-label='Super Like'], [aria-label='Accept']")
        .evaluateAll((buttons) => {
          const centers = buttons.map((button) => {
            const { top, height } = button.getBoundingClientRect();
            return top + height / 2;
          });
          return Math.max(...centers) - Math.min(...centers);
        }),
    )
    .toBeLessThan(2);
  const results = preview.getByRole("radiogroup", { name: "Comparison Results" });
  await expect(
    preview.getByRole("group", { name: "Result Caption" }).getByText(/^Bold · /),
  ).toBeVisible();
  await expect(results.getByRole("radio", { name: "C · Bold", exact: true })).toBeChecked();
  await results.getByText("A", { exact: true }).click();
  await expect(results.getByRole("radio", { name: "A · Plain", exact: true })).toBeChecked();
  await previewActions.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(preview).toBeHidden();
  await expect.poll(() => dream.requests[2]?.body).toEqual({ answer: "a" });
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(card).toBeVisible();
  await expect.poll(() => dream.requests[3]?.body).toEqual({ ids: ["side-0", "side-1", "side-2"] });
  await card.getByRole("button", { name: "View C · Bold", exact: true }).click();
  await preview.getByRole("button", { name: "Mark This Variant" }).click();
  await preview.getByRole("button", { name: "Comparison Actions" }).click();
  await page.getByRole("menuitem", { name: "Like All", exact: true }).click();
  await expect(preview).toBeHidden();
  await expect.poll(() => dream.requests[4]?.body).toEqual({ answer: "abc", like: true });
  expect([0, 1, 2].map((side) => dream.known.get(`side-${side}`)?.rating)).toEqual([
    "liked",
    "liked",
    "liked",
  ]);
});

test("Comparison suggestions use the side shown in fullscreen @shared", async ({ page }) => {
  await fixtures(page);
  const side = (id: string, index: 0 | 1) => {
    const item = dreamItem(id);
    return {
      ...item,
      dream: {
        ...item.dream,
        pair: { id: "pair", side: index, question: "Which Image?", label: id },
      },
    };
  };
  const dream = await serveDream(page, { unseen: [side("Quiet", 0), side("Bright", 1)] });
  await page.route("**/api/suggestions", (route) =>
    route.fulfill({
      json: {
        suggestions: [{ label: "Closer Crop", request: "crop closer", prompt: "A closer crop" }],
      },
    }),
  );
  await page.goto("/dream");
  await page.getByRole("button", { name: "View A · Quiet", exact: true }).click();
  const preview = page.getByRole("dialog", { name: "Generation", exact: true });
  const bright = preview.getByRole("radio", { name: "B · Bright", exact: true });
  await bright.press("Space");
  await expect(bright).toBeChecked();
  const request = page.waitForRequest(
    (req) => req.url().endsWith("/api/suggestions") && req.method() === "POST",
  );
  await preview.getByRole("button", { name: "AI", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Custom…", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Edit Comparison", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Closer Crop", exact: true })).toBeVisible();
  expect((await request).postDataJSON()).toMatchObject({
    surface: "viewer",
    jobId: "job-Bright",
    itemId: "Bright",
  });
  expect(dream.requests).toEqual([]);
});

test("This Week shows the best kept results, what worked, what was passed and what comes next @shared", async ({
  page,
}) => {
  await fixtures(page);
  const kept = (id: string) =>
    dreamItem(id, { dream: { prompt: "p", why: "", at: stamp, state: "kept" } });
  await serveDream(page, {
    week: {
      kept: 2,
      passed: 3,
      top: [kept("best"), kept("next")],
      best: {
        models: [{ name: "Flux 2", kept: 2, passed: 1 }],
        loras: [],
        themes: [{ name: "forest", kept: 2, passed: 0 }],
      },
      passedThemes: [{ name: "city", kept: 0, passed: 2 }],
      reasons: [
        { reason: "taste", count: 2 },
        { reason: "glitch", count: 1 },
      ],
      next: {
        models: ["Flux 2"],
        loras: [],
        themes: ["forest"],
        projects: ["Moss"],
        explore: 0.95,
      },
    },
  });
  await page.goto("/dream");
  await showView(page, "This Week");
  await expect(page).toHaveURL(/\/dream\/week$/);
  await expect(page.getByText("2 results kept and 3 passed in the last seven days.")).toBeVisible();
  // The deck's Images and Videos stay with the deck.
  await expect(page.getByRole("radio", { name: /^Images/ })).toHaveCount(0);
  const best = page.getByRole("table", { name: "Worked Best" });
  await expect(best.getByText("Flux 2", { exact: true })).toBeVisible();
  await expect(best.getByText("67% (2 of 3)", { exact: true })).toBeVisible();
  await expect(page.getByText("Not My Taste (2), Glitch (1)", { exact: true })).toBeVisible();
  await expect(page.getByText("Themes: city (2)", { exact: true })).toBeVisible();
  await expect(page.getByText("Projects: Moss", { exact: true })).toBeVisible();
  await expect(page.getByText("Explores 95% of new ideas", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "View Dream prompt best", exact: true }).click();
  const viewer = page.getByRole("dialog");
  await expect(viewer.getByRole("img", { name: "Dream prompt best" })).toBeVisible();
});

test("Discarded Dream results can be viewed and accepted after all, or deleted all at once", async ({
  page,
}) => {
  await fixtures(page);
  const discarded = (id: string) =>
    dreamItem(id, { dream: { prompt: "p", why: "", at: "", state: "discarded" } });
  const dream = await serveDream(page, {
    discarded: [discarded("gone"), discarded("other"), discarded("last")],
  });
  await page.goto("/dream");
  await showView(page, "Discards");
  await expect(
    page.getByRole("heading", { level: 1, name: "Discards", exact: true }),
  ).toBeAttached();
  // Every Dream view keeps one toolbar: its media with their counts, then Pause.
  await expect(page.getByRole("radio", { name: "Images (3)", exact: true })).toBeChecked();
  await expect(page.getByRole("button", { name: "Pause Dream", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Accept Dream prompt gone", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Accept Dream prompt gone", exact: true }),
  ).toBeHidden();
  await page.getByRole("button", { name: "View Dream prompt other", exact: true }).click();
  const viewer = page.getByRole("dialog");
  await viewer
    .getByRole("group", { name: "Discard Actions" })
    .getByRole("button", { name: "Accept", exact: true })
    .click();
  await expect(viewer.getByRole("img", { name: "Dream prompt last" })).toBeVisible();
  if (!test.info().project.use.isMobile) {
    // The first Escape closes the docked Details, the next the viewer.
    await page.keyboard.press("Escape");
    await expect(viewer).toBeVisible();
  }
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();
  await page.getByRole("button", { name: "Delete All", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Delete All Discards", exact: true });
  await confirm.getByRole("button", { name: "Delete All", exact: true }).click();
  await expect(confirm).toBeHidden();
  await expect(page.getByText("No discards.", { exact: true })).toBeVisible();
  expect(verdicts(dream)).toEqual([
    "POST /api/dream/gone/keep",
    "POST /api/dream/other/keep",
    "DELETE /api/dream/discarded",
  ]);
});

test("Dream records the shown card and fullscreen set members once @shared", async ({ page }) => {
  await fixtures(page);
  const member = (id: string, index: number) =>
    dreamItem(id, {
      createdAt: stamp,
      resultSet: { id: "night-out", index, title: "Night Out", source: "dream" },
    });
  const viewed: string[] = [];
  await page.route(/\/api\/gallery\/items\/[^/]+\/viewed$/, (route) => {
    viewed.push(decodeURIComponent(new URL(route.request().url()).pathname.split("/").at(-2)!));
    return route.fulfill({ json: { ok: true } });
  });
  await serveDream(page, {
    unseen: [
      dreamItem("lead", { createdAt: "2026-10-24T00:00:00.000Z" }),
      member("cover", 0),
      member("middle", 1),
      member("last", 2),
    ],
  });
  await page.goto("/dream");
  await expect.poll(() => viewed).toEqual(["lead"]);
  await dreamAction(page, "Accept");
  await expect.poll(() => viewed).toEqual(["lead", "cover"]);

  await page.getByRole("button", { name: "View Set (3)", exact: true }).click();
  const viewer = page.getByRole("dialog", { name: "Generation", exact: true });
  await expect(viewer.getByRole("img", { name: "Dream prompt cover", exact: true })).toBeVisible();
  await viewer.getByRole("radio", { name: "2", exact: true }).press("Space");
  await expect(viewer.getByRole("img", { name: "Dream prompt middle", exact: true })).toBeVisible();
  await expect.poll(() => viewed).toEqual(["lead", "cover", "middle"]);
  await page.keyboard.press("ArrowLeft");
  await expect(viewer.getByRole("img", { name: "Dream prompt cover", exact: true })).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(viewer.getByRole("img", { name: "Dream prompt middle", exact: true })).toBeVisible();
  expect(viewed).toEqual(["lead", "cover", "middle"]);
});

test("A recreated Dream image can swipe back to its liked original", async ({
  page,
  isMobile,
  browserName,
}) => {
  const state = await fixtures(page);
  state.gallery.push({
    ...dreamItem("liked-original", { prompt: "Original clockmaker" }),
    dream: undefined,
    rating: "liked",
  });
  const dream = await serveDream(page, {
    unseen: [
      dreamItem("recreated", {
        prompt: "Recreated clockmaker",
        parentItemId: "liked-original",
      }),
    ],
  });
  let releaseSource!: () => void;
  const source = new Promise<void>((resolve) => (releaseSource = resolve));
  await page.route("**/api/gallery/items/liked-original", async (route) => {
    await source;
    await route.fallback();
  });
  const request = page.waitForRequest("**/api/gallery/items/liked-original");
  await page.goto("/dream");
  await request;
  await page.getByRole("button", { name: "View", exact: true }).click();
  const viewer = page.getByRole("dialog");
  const versions = viewer.getByRole("radiogroup", { name: "Image Versions", exact: true });
  const zoom = viewer.getByRole("button", { name: "Change Image Zoom", exact: true });
  const currentImage = zoom.getByRole("img", { name: "Recreated clockmaker", exact: true });
  const originalImage = zoom.getByRole("img", { name: "Original clockmaker", exact: true });
  const caption = viewer.getByRole("group", { name: "Result Caption", exact: true });
  const title = caption.getByText("Recreated Clockmaker", { exact: true });
  await expect(currentImage).toBeInViewport();
  await expect
    .poll(() => currentImage.evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBeGreaterThan(0);
  await expect(versions).toBeHidden();
  const initial = await currentImage.evaluate((image) => {
    const { y, height } = image.getBoundingClientRect();
    return { y, height };
  });
  releaseSource();
  await expect(versions.getByRole("radio", { name: "Current", exact: true })).toBeChecked();
  await expect
    .poll(async () => {
      const [chip, text, picture] = await Promise.all([
        versions.boundingBox(),
        title.boundingBox(),
        currentImage.boundingBox(),
      ]);
      if (!chip || !text || !picture) return;
      return {
        aboveCaption: chip.y + chip.height <= text.y,
        centred: Math.abs(chip.x + chip.width / 2 - picture.x - picture.width / 2) < 2,
        stableTop: Math.abs(picture.y - initial.y) < 2,
        stableHeight: Math.abs(picture.height - initial.height) < 2,
      };
    })
    .toEqual({ aboveCaption: true, centred: true, stableTop: true, stableHeight: true });
  expect(state.gallery[0].viewed).toBeUndefined();
  if (isMobile && browserName === "chromium") await drag(page, currentImage, 160);
  else await page.keyboard.press("ArrowLeft");
  await expect(originalImage).toBeInViewport();
  await expect
    .poll(async () => Math.abs((await originalImage.boundingBox())!.height - initial.height))
    .toBeLessThan(2);
  await expect.poll(() => state.gallery[0].viewed).toBe(true);
  await expect(versions.getByRole("radio", { name: "Original", exact: true })).toBeChecked();
  await expect(viewer.getByRole("button", { name: "Accept", exact: true })).toBeHidden();
  expect(verdicts(dream)).toEqual([]);
  if (isMobile && browserName === "chromium") await drag(page, originalImage, -160);
  else await page.keyboard.press("ArrowRight");
  await expect(currentImage).toBeInViewport();
  await viewer.getByRole("button", { name: "Accept", exact: true }).click();
  await expect.poll(() => verdicts(dream)).toEqual(["POST /api/dream/recreated/keep"]);
});

test("The fullscreen comparison keeps the active result in its selector", async ({ page }) => {
  await fixtures(page);
  const labels = [
    "Low strength with soft portrait lighting",
    "Moderate strength with soft portrait lighting",
    "Higher strength with soft portrait lighting",
  ];
  const sides = labels.map((label, side) =>
    dreamItem(`long-choice-${side}`, {
      dream: {
        prompt: "A clockmaker in her workshop",
        why: "",
        at: stamp,
        state: "unseen",
        pair: { id: "strengths", side, size: 3, question: "Which Strength?", label },
      },
    }),
  );
  await serveDream(page, { unseen: sides });
  await page.goto("/dream");
  await page.getByRole("button", { name: `View A · ${labels[0]}`, exact: true }).click();
  const viewer = page.getByRole("dialog");
  const options = viewer.getByRole("radiogroup", { name: "Comparison Results", exact: true });
  await expect(viewer.getByRole("button", { name: "Close Generation", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(options.getByRole("radio", { name: `B · ${labels[1]}`, exact: true })).toBeChecked();
  await page.keyboard.press("ArrowRight");
  const final = options.getByRole("radio", { name: `C · ${labels[2]}`, exact: true });
  await expect(final).toBeChecked();
  await expect
    .poll(() =>
      final.evaluate((element: HTMLInputElement) => {
        const label = element.labels?.[0]?.getBoundingClientRect();
        const row = element.closest('[role="radiogroup"]')?.parentElement?.getBoundingClientRect();
        return Boolean(label && row && label.right <= row.right + 1 && label.left >= row.left - 1);
      }),
    )
    .toBe(true);
});

test("The preview swipes between comparison sides and Super Likes the shown image", async ({
  page,
  isMobile,
  browserName,
}) => {
  await fixtures(page);
  const portrait =
    "data:image/svg+xml," +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="420" height="1200"><rect width="420" height="1200" fill="#335"/></svg>',
    );
  const side = (id: string, index: 0 | 1, label: string) =>
    dreamItem(id, {
      prompt: `Side ${label}`,
      url: portrait,
      thumbnailUrl: portrait,
      width: 420,
      height: 1200,
      dream: {
        prompt: "Dream prompt fox",
        why: "",
        at: "",
        state: "unseen",
        pair: { id: "steps", side: index, question: "Which Steps?", label },
      },
    });
  const dream = await serveDream(page, {
    unseen: [side("sa", 0, "20 Steps"), side("sb", 1, "40 Steps")],
  });
  await page.goto("/dream");
  const comparisonCard = page.getByRole("group", { name: "Which Steps?", exact: true });
  await expect(
    comparisonCard.getByRole("img", { name: "Side 20 Steps" }).locator(".."),
  ).not.toHaveAttribute("data-align-top");
  await comparisonCard.getByRole("button", { name: "View A · 20 Steps", exact: true }).click();
  const viewer = page.getByRole("dialog");
  await expect(viewer.getByRole("button", { name: "Close Generation" })).toBeFocused();
  // The top names the shown side, and arrow keys switch sides as swipes do.
  await expect(viewer.getByRole("region", { name: "A · 20 Steps", exact: true })).toBeVisible();
  const first = viewer.getByRole("img", { name: "Side 20 Steps" });
  await expect(first).toBeInViewport();
  const selector = viewer.getByRole("radiogroup", { name: "Comparison Results" });
  const caption = viewer
    .getByRole("group", { name: "Result Caption", exact: true })
    .getByText("Side 20 Steps", { exact: true });
  await expect
    .poll(async () => {
      const tabs = (await selector.boundingBox())!;
      const text = (await caption.boundingBox())!;
      const picture = (await first.boundingBox())!;
      const stage = (await viewer.locator('[data-full="true"]').boundingBox())!;
      return tabs.y < text.y && Math.abs(picture.y - stage.y) < 2;
    })
    .toBe(true);
  await page.keyboard.press("ArrowRight");
  await expect(viewer.getByRole("region", { name: "B · 40 Steps", exact: true })).toBeVisible();
  await expect(viewer.getByRole("img", { name: "Side 40 Steps" })).toBeInViewport();
  await page.keyboard.press("ArrowLeft");
  await expect(viewer.getByRole("img", { name: "Side 20 Steps" })).toBeInViewport();

  if (isMobile && browserName === "chromium") {
    await drag(page, viewer.getByRole("img", { name: "Side 20 Steps" }), -160);
    await expect(viewer.getByRole("region", { name: "B · 40 Steps", exact: true })).toBeVisible();
    await expect(viewer.getByRole("img", { name: "Side 40 Steps" })).toBeInViewport();
    await drag(page, viewer.getByRole("img", { name: "Side 40 Steps" }), 0, 160);
    await expect(viewer).toBeHidden();
    const reopen = page.getByRole("button", { name: "View B · 40 Steps", exact: true });
    await expect(reopen).toBeFocused();
    await reopen.click();
  } else {
    await page.keyboard.press("ArrowRight");
  }
  expect(dream.requests).toEqual([]);

  const answers = viewer.getByRole("group", { name: "Dream Actions" });
  await expectActions(answers, ["Undo", "Report", "Pass", "Super Like", "Accept", "Animate", "AI"]);
  await viewer.getByRole("button", { name: "Comparison Actions", exact: true }).click();
  await expect(page.getByRole("menuitem")).toHaveText(["Accept Both", "Like All", "Pass Both"]);
  await page.keyboard.press("Escape");
  await answers.getByRole("button", { name: "Super Like", exact: true }).click();
  await expect(viewer).toBeHidden();
  await expect(page.getByText("Nothing new yet.", { exact: true })).toBeVisible();
  await expect.poll(() => dream.requests.length).toBe(1);
  expect(verdicts(dream)).toEqual(["POST /api/dream/pairs/steps/answer"]);
  expect(dream.requests[0].body).toEqual({ answer: "b", like: true });
  await expect.poll(() => dream.known.get("sb")?.rating).toBe("liked");
});

for (const labels of [
  ["Soft", "Warm"],
  ["Soft", "Midday", "Warm"],
]) {
  test(`Fullscreen Pass withdraws only the shown side of a ${labels.length}-way comparison @shared`, async ({
    page,
  }) => {
    await fixtures(page);
    const dream = await serveDream(page, {
      unseen: labels.map((label, side) => {
        const item = dreamItem(`option-${side}`);
        return {
          ...item,
          dream: {
            ...item.dream,
            pair: {
              id: "lighting",
              side,
              size: labels.length === 3 ? 3 : undefined,
              question: "Which Lighting?",
              label,
            },
          },
        };
      }),
    });
    await page.goto("/dream");
    await page.getByRole("button", { name: `View B · ${labels[1]}`, exact: true }).click();
    const preview = page.getByRole("dialog", { name: "Generation", exact: true });
    const actions = preview.getByRole("group", { name: "Dream Actions" });
    const pass = actions.getByRole("button", { name: "Pass", exact: true });
    await pass.click();
    const next = labels.length === 3 ? "option-2" : "option-0";
    await expect(
      preview.getByRole("img", { name: `Dream prompt ${next}`, exact: true }),
    ).toBeVisible();
    await expect(pass).not.toBeFocused();
    await expect
      .poll(() => dream.requests[0]?.body)
      .toEqual({
        ids: ["option-1"],
        reason: "skip",
        shownPairId: "lighting",
      });
    expect(dream.unseen.map(({ id }) => id)).toEqual(
      labels.map((_, index) => `option-${index}`).filter((id) => id !== "option-1"),
    );
    await actions.getByRole("button", { name: "Undo", exact: true }).click();
    const results = preview.getByRole("radiogroup", { name: "Comparison Results" });
    await expect(
      results.getByRole("radio", { name: `B · ${labels[1]}`, exact: true }),
    ).toBeChecked();
    await expect.poll(() => dream.requests[1]?.body).toEqual({ ids: ["option-1"] });
    await preview.getByRole("button", { name: "Comparison Actions", exact: true }).click();
    await page
      .getByRole("menuitem", { name: labels.length === 3 ? "Pass All" : "Pass Both", exact: true })
      .click();
    await expect(preview).toBeHidden();
    await expect
      .poll(() => dream.requests[2]?.body)
      .toEqual({
        ids: labels.map((_, index) => `option-${index}`),
        reason: "skip",
      });
  });
}

test("Dream comparison marks follow variants and Undo brings them back @shared", async ({
  page,
}) => {
  await fixtures(page);
  const names = ["Soft", "Midday", "Warm"];
  const dream = await serveDream(page, {
    unseen: names.map((label, side) =>
      dreamItem(`marked-${side}`, {
        dream: {
          state: "unseen",
          pair: { id: "marked", size: 3, side, question: "Which Lighting?", label },
        },
      }),
    ),
  });
  await page.goto("/dream");
  const comparison = page.getByRole("group", { name: "Which Lighting?", exact: true });
  const first = comparison.getByRole("button", { name: "View A · Soft", exact: true });
  await first.click();
  const viewer = page.getByRole("dialog", { name: "Generation", exact: true });
  const mark = viewer.getByRole("button", { name: "Mark This Variant", exact: true });
  await mark.click();
  await expect(mark).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("ArrowRight");
  await expect(mark).toHaveAttribute("aria-pressed", "false");
  await mark.click();
  await mark.click();
  await expect(mark).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("ArrowRight");
  await mark.click();
  await viewer.getByRole("button", { name: "Close Generation" }).click();
  await expect(viewer).toBeHidden();
  await first.click();
  await expect(mark).toHaveAttribute("aria-pressed", "true");
  await expect(viewer.getByRole("button", { name: "Pass All", exact: true })).toBeVisible();
  await viewer.getByRole("button", { name: "Super Like Marked", exact: true }).click();
  await expect(page.getByText("Nothing new yet.", { exact: true })).toBeVisible();
  const ratings = () => names.map((_, side) => dream.known.get(`marked-${side}`)?.rating);
  await expect.poll(ratings).toEqual(["liked", "disliked", "liked"]);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await first.click();
  await expect(mark).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("ArrowRight");
  await expect(mark).toHaveAttribute("aria-pressed", "false");
  await viewer.getByRole("button", { name: "Accept Marked", exact: true }).click();
  await expect(page.getByText("Nothing new yet.", { exact: true })).toBeVisible();
  await expect.poll(ratings).toEqual([undefined, "disliked", undefined]);
  expect(
    dream.requests.filter(({ path }) => path.endsWith("/answer")).map(({ body }) => body),
  ).toEqual([{ answer: "ac", like: true }, { answer: "ac" }]);
});

test("Preview uses viewer gestures and its buttons judge and undo", async ({
  page,
  isMobile,
  browserName,
}) => {
  await fixtures(page);
  const dream = await serveDream(page, {
    unseen: ["one", "two", "three"].map((id) => dreamItem(id)),
  });
  await page.goto("/dream");
  await current(page).getByRole("button", { name: "View", exact: true }).click();
  const preview = page.getByRole("dialog", { name: "Generation", exact: true });
  const card = preview.getByRole("group", { name: "Current Dream", exact: true });
  await expect(card.getByRole("img", { name: "Dream prompt one", exact: true })).toBeVisible();
  if (isMobile && browserName === "chromium") {
    await drag(page, card.getByRole("img", { name: "Dream prompt one" }), 160);
    await expect(card.getByRole("img", { name: "Dream prompt one" })).toBeInViewport();
    await drag(page, card.getByRole("img", { name: "Dream prompt one" }), 0, -160);
    const details = page.getByRole("dialog").filter({
      has: page.getByRole("button", { name: "Close Details", exact: true }),
    });
    await expect(details).toContainText("Dream prompt one");
    await closeDetails(preview, details, isMobile);
    await drag(page, card.getByRole("img", { name: "Dream prompt one" }), 0, 160);
    await expect(preview).toBeHidden();
    await current(page).getByRole("button", { name: "View", exact: true }).click();
  }
  expect(dream.requests).toEqual([]);
  await preview.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(card.getByRole("img", { name: "Dream prompt two", exact: true })).toBeVisible();
  await preview
    .getByRole("group", { name: "Dream Actions", exact: true })
    .getByRole("button", { name: "Undo", exact: true })
    .click();
  await expect(card.getByRole("img", { name: "Dream prompt one", exact: true })).toBeVisible();
  const details = await previewDetails(preview, isMobile);
  await expect(details).toContainText("Dream prompt one");
  await closeDetails(preview, details, isMobile);
  const pass = (await preview.getByRole("button", { name: "Pass", exact: true }).boundingBox())!;
  await page.mouse.move(pass.x + pass.width / 2, pass.y + pass.height / 2);
  await page.mouse.down();
  try {
    await expect(page.getByRole("menu", { name: "Pass Reason", exact: true })).toBeVisible();
  } finally {
    await page.mouse.up();
  }
  await confirmPass(page, "Glitch");
  await expect(card.getByRole("img", { name: "Dream prompt two", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(preview).toBeHidden();
  await expect(
    current(page).getByRole("img", { name: "Dream prompt two", exact: true }),
  ).toBeVisible();
  await expect(current(page).getByRole("button", { name: "View", exact: true })).toBeFocused();
  await expect
    .poll(() => verdicts(dream))
    .toEqual(["POST /api/dream/one/keep", "POST /api/dream/undo", "POST /api/dream/pass"]);
  expect(dream.requests[2].body).toEqual({ ids: ["one"], reason: "glitch" });
});

test("Dream fullscreen closes from the letterbox and a tap shows or hides all its chrome", async ({
  page,
  isMobile,
}) => {
  await fixtures(page);
  const image =
    "data:image/svg+xml," +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="200"><rect width="1200" height="200" fill="#335"/></svg>',
    );
  const dream = await serveDream(page, {
    unseen: [dreamItem("wide", { url: image, thumbnailUrl: image, width: 1200, height: 200 })],
  });
  await page.goto("/dream");
  const open = current(page).getByRole("button", { name: "View", exact: true });
  await open.click();
  const preview = page.getByRole("dialog", { name: "Generation", exact: true });
  const card = preview.getByRole("group", { name: "Current Dream", exact: true });
  const picture = card
    .getByRole("button", { name: "Change Image Zoom", exact: true })
    .getByRole("img", { name: "Dream prompt wide", exact: true });
  await expect(picture).toBeVisible();
  await expect
    .poll(async () => {
      const [media, stage] = await Promise.all([picture.boundingBox(), card.boundingBox()]);
      return media && stage ? Math.abs(media.y - stage.y) : Infinity;
    })
    .toBeLessThan(2);
  const stage = (await card.boundingBox())!;
  const media = (await picture.boundingBox())!;
  const x = stage.x + stage.width / 2;
  expect(stage.y + stage.height).toBeGreaterThan(media.y + media.height);
  const y = (stage.y + stage.height + media.y + media.height) / 2;
  if (isMobile) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
  await expect(preview).toBeHidden();
  await expect(open).toBeFocused();

  await open.click();
  const header = preview.getByRole("group", { name: "Viewer Header", exact: true });
  const actions = preview.getByRole("group", { name: "Dream Actions", exact: true });
  const caption = preview.getByRole("group", { name: "Result Caption", exact: true });
  const tap = () => (isMobile ? picture.tap() : picture.click());
  // The chrome, the card's text and the verdicts show together, and a tap hides them all.
  await expect(header).toBeVisible();
  await expect(caption).toBeVisible();
  await expect(actions).toBeVisible();
  await tap();
  await expect(caption).toBeHidden();
  await expect
    .poll(async () => {
      const [media, stage] = await Promise.all([picture.boundingBox(), card.boundingBox()]);
      return Boolean(media && stage && media.y > stage.y + 20);
    })
    .toBe(true);
  await expect(header).toBeHidden();
  await expect(actions).toBeHidden();
  await tap();
  await expect(header).toBeVisible();
  await expect(caption).toBeVisible();
  await expect(actions).toBeVisible();
  // Hiding the chrome from one of its own controls keeps the shortcut working.
  await header.getByRole("button", { name: "Close Generation", exact: true }).focus();
  await page.keyboard.press("c");
  await expect(header).toBeHidden();
  await expect(caption).toBeHidden();
  await page.keyboard.press("c");
  await expect(header).toBeVisible();
  await expect(caption).toBeVisible();
  expect(verdicts(dream)).toEqual([]);
});

test("Dream uses Gallery titles and keeps its reason and project in Details @shared", async ({
  page,
}) => {
  const state = await fixtures(page);
  await serveDream(page, {
    unseen: [
      dreamItem("clip", {
        title: "Laugh at the Mirror",
        settings: { loras: [{ name: "detail.safetensors", strength: 1 }] },
        dream: {
          ...dreamItem("clip").dream,
          why: "Extended with FastH3 v2 · Arcing handheld camera to the mirror.",
          inputs: { project: "Mirror Study" },
        },
      }),
    ],
  });
  await page.goto("/dream");
  await current(page).getByRole("button", { name: "View", exact: true }).click();
  const preview = page.getByRole("dialog", { name: "Generation", exact: true });
  const caption = preview.getByRole("group", { name: "Result Caption", exact: true });
  await expect(caption.getByText("Laugh at the Mirror", { exact: true })).toBeVisible();
  await expect(caption).not.toContainText("Arcing handheld camera to the mirror.");
  await expect(caption).not.toContainText("Mirror Study");
  const details = await previewDetails(preview, false);
  await expect(
    details.getByText("Extended with FastH3 v2 · Arcing handheld camera to the mirror.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(details).toContainText("Mirror Study");
  await expect(details.getByRole("heading", { name: "LoRAs", exact: true })).toBeVisible();
  const like = details.getByRole("button", { name: "Like Detail Slider", exact: true });
  const dislike = details.getByRole("button", { name: "Dislike Detail Slider", exact: true });
  await like.press("Enter");
  await expect(like).toHaveAttribute("aria-pressed", "true");
  await dislike.click();
  await expect(dislike).toHaveAttribute("aria-pressed", "true");
  await expect
    .poll(() => state.loraOperations)
    .toEqual([
      { op: "rating", name: "detail.safetensors", rating: "liked" },
      { op: "rating", name: "detail.safetensors", rating: "disliked" },
    ]);
});

test("A comparison keeps its layout while its pictures load", async ({ page }) => {
  await fixtures(page);
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/slow-side-\w+\.svg$/, async (route) => {
    await held;
    await route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="832" height="1216"><rect width="832" height="1216" fill="#335"/></svg>',
    });
  });
  const side = (id: string, index: 0 | 1) =>
    dreamItem(id, {
      url: `/slow-side-${id}.svg`,
      thumbnailUrl: `/slow-side-${id}.svg`,
      width: 832,
      height: 1216,
      dream: {
        ...dreamItem(id).dream,
        pair: { id: "steps", side: index, question: "Which Steps?", label: id },
      },
    });
  await serveDream(page, { unseen: [side("sa", 0), side("sb", 1)] });
  await page.goto("/dream");
  const pair = page.getByRole("group", { name: "Which Steps?", exact: true });
  const grid = pair.locator("[data-side]").first().locator("..");
  await expect(grid).toBeVisible();
  const before = await grid.getAttribute("data-stacked");
  // Every change to the layout attribute from here on is recorded.
  await grid.evaluate((node) => {
    (window as any).relaid = 0;
    new MutationObserver(() => (window as any).relaid++).observe(node, {
      attributeFilter: ["data-stacked"],
    });
  });
  release();
  await expect
    .poll(() =>
      pair
        .locator("img[alt]:not([alt=''])")
        .evaluateAll((images) => images.map((image) => (image as HTMLImageElement).naturalWidth)),
    )
    .toEqual([832, 832]);
  expect(await grid.getAttribute("data-stacked")).toBe(before);
  expect(await page.evaluate(() => (window as any).relaid)).toBe(0);
});

test("Comparisons keep their media, selector, caption and verdicts in place across sides and cards", async ({
  page,
}) => {
  await fixtures(page);
  const titles = [
    "Keeper",
    "A lighthouse keeper climbing the long spiral stair at dusk, a lantern in one hand and the rail in the other",
    "Lamp",
  ];
  const side = (pair: string, index: number, size: number, label: string) =>
    dreamItem(`${pair}-${index}`, {
      title: titles[index],
      dream: {
        ...dreamItem(pair).dream,
        pair: { id: pair, side: index, size, question: `Which ${pair}?`, label },
      },
    });
  await serveDream(page, {
    unseen: [
      side("Steps", 0, 2, "20 Steps"),
      side("Steps", 1, 2, "40 Steps, a variant whose label runs long"),
      ...[0, 1, 2].map((index) => side("Guidance", index, 3, `Guidance ${index + 3}`)),
      dreamItem("single", { createdAt: "2020-01-01T00:00:00.000Z" }),
    ],
  });
  const box = async (target: Locator) => {
    const { x, y, width, height } = (await target.boundingBox())!;
    return { x, y, width, height };
  };
  /** Once settled, the box after a step matches the one before it to within a pixel. */
  const expectSame = (target: Locator, before: Awaited<ReturnType<typeof box>>) =>
    expect
      .poll(async () => {
        const after = await box(target);
        return Math.max(
          ...(["x", "y", "width", "height"] as const).map((key) =>
            Math.abs(after[key] - before[key]),
          ),
        );
      })
      .toBeLessThanOrEqual(1);
  await page.goto("/dream");
  const stage = page.locator('[data-depth="0"]');
  const answers = page.getByRole("group", { name: "Comparison Answers", exact: true });
  await expect(page.getByRole("group", { name: "Which Steps?", exact: true })).toBeVisible();
  const deck = { card: await box(stage), answers: await box(answers) };

  // Full screen keeps the media, selector, caption and verdicts still as the sides change.
  await stage.getByRole("button", { name: "View A · 20 Steps", exact: true }).click();
  const viewer = page.getByRole("dialog", { name: "Generation", exact: true });
  const media = (name: string) => viewer.getByRole("region", { name, exact: true });
  const selector = viewer.getByRole("radiogroup", { name: "Comparison Results", exact: true });
  const caption = viewer.getByRole("group", { name: "Result Caption", exact: true });
  const verdicts = viewer.getByRole("group", { name: "Dream Actions", exact: true });
  await expect(media("A · 20 Steps")).toBeVisible();
  const shown = {
    media: await box(media("A · 20 Steps")),
    selector: await box(selector),
    caption: await box(caption),
    verdicts: await box(verdicts),
  };
  await page.keyboard.press("ArrowRight");
  const longSide = media("B · 40 Steps, a variant whose label runs long");
  await expect(longSide).toBeVisible();
  await expect(caption.getByText(titles[1], { exact: true })).toBeVisible();
  await expectSame(longSide, shown.media);
  await expectSame(selector, shown.selector);
  await expectSame(caption, shown.caption);
  await expectSame(verdicts, shown.verdicts);

  // The next comparison opens with its verdicts and media where the last one's were.
  await verdicts.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(media("A · Guidance 3")).toBeVisible();
  await expectSame(media("A · Guidance 3"), shown.media);
  await expectSame(verdicts, shown.verdicts);
  const captionThree = await box(caption);
  await page.keyboard.press("ArrowRight");
  await expect(media("B · Guidance 4")).toBeVisible();
  await expectSame(caption, captionThree);
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();

  // Back in the deck, a three-way comparison and a single card keep the first card's size.
  await expect(page.getByRole("group", { name: "Which Guidance?", exact: true })).toBeVisible();
  await expectSame(stage, deck.card);
  await expectSame(answers, deck.answers);
  await page.keyboard.press("ArrowRight");
  await expect(current(page)).toBeVisible();
  await expectSame(current(page), deck.card);
  await expectSame(page.getByRole("group", { name: "Dream Actions", exact: true }), deck.answers);
});

test("The Dream tab counts the results waiting for a verdict, a comparison as one @shared", async ({
  page,
}) => {
  await fixtures(page);
  const side = (id: string, index: 0 | 1) =>
    dreamItem(id, {
      dream: {
        ...dreamItem(id).dream,
        pair: { id: "steps", side: index, question: "Which Steps?", label: id },
      },
    });
  await serveDream(page, {
    unseen: [...["one", "two", "three"].map((id) => dreamItem(id)), side("sa", 0), side("sb", 1)],
  });
  await page.goto("/images");
  const tab = page
    .getByRole("navigation", { name: "Creative Modes" })
    .getByRole("link", { name: "Dream", exact: true });
  await expect(tab).toHaveAccessibleDescription("4 Unseen");
  await tab.click();
  await expect(
    current(page).getByRole("img", { name: "Dream prompt one", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(tab).toHaveAccessibleDescription("3 Unseen");
});

test("Project results remain visible when the next page fails and can be retried @shared", async ({
  page,
}) => {
  await fixtures(page);
  await serveDream(page, {
    projects: [
      {
        id: "project-coast",
        name: "Coast",
        brief: { description: "Seabirds", styles: "", avoid: "" },
        constraints: { profiles: [], aspects: [], resolutions: [], loras: [], ranges: {} },
      },
    ],
  });
  let recover = false;
  await page.route("**/api/dream/projects/project-coast/results?**", (route) => {
    const cursor = new URL(route.request().url()).searchParams.get("cursor");
    if (cursor && !recover)
      return route.fulfill({ status: 503, json: { error: "Results are briefly unavailable." } });
    return route.fulfill({
      json: {
        items: [dreamItem(cursor ? "tern" : "gull")],
        nextCursor: cursor ? "" : "next",
      },
    });
  });

  await page.goto("/dream/projects/project-coast");
  const results = page.getByRole("region", { name: "Results", exact: true });
  const first = results.getByRole("button", { name: "View Dream prompt gull", exact: true });
  await expect(first).toBeVisible();
  await results.getByRole("button", { name: "Load More", exact: true }).click();
  await expect(results.getByRole("alert")).toContainText("Results are briefly unavailable.");
  await expect(first).toBeVisible();
  recover = true;
  await results.getByRole("button", { name: "Retry Loading", exact: true }).click();
  await expect(
    results.getByRole("button", { name: "View Dream prompt tern", exact: true }),
  ).toBeVisible();
  await expect(first).toBeVisible();
});

test("Project results judge intact comparisons together and interrupted results on their own @shared", async ({
  page,
}) => {
  await fixtures(page);
  const projectId = "project-coast";
  const side = (id: string, index: number, pairId: string) => {
    const item = dreamItem(id);
    return {
      ...item,
      dream: {
        ...item.dream,
        projectId,
        pair: {
          id: pairId,
          side: index,
          size: 3,
          question: "Which Model?",
          label: ["Model A", "Model B", "Model C"][index],
        },
      },
    };
  };
  const sides = ["a", "b", "c"].map((id, index) => side(id, index, "intact"));
  const survivor = side("survivor", 0, "interrupted");
  const dream = await serveDream(page, {
    projects: [
      {
        id: projectId,
        name: "Coast",
        brief: { description: "", styles: "", avoid: "" },
        constraints: { profiles: [], aspects: [], resolutions: [], loras: [], ranges: {} },
      },
    ],
    stats: {
      [projectId]: {
        kept: 0,
        liked: 0,
        missed: 0,
        discarded: 0,
        review: null,
        share: 0,
        results: [sides[0], survivor],
      },
    },
    unseen: [...sides, { ...survivor, dream: { ...survivor.dream, pair: undefined } }],
  });

  await page.goto(`/dream/projects/${projectId}`);
  const projectResults = page.getByRole("region", { name: "Results", exact: true });
  await projectResults.getByRole("button", { name: "View Dream prompt a", exact: true }).click();
  const preview = page.getByRole("dialog", { name: "Generation", exact: true });
  const actions = preview.getByRole("group", { name: "Dream Actions" });
  await expect(actions.getByRole("button", { name: "Pass All", exact: true })).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(preview.getByRole("img", { name: "Dream prompt b", exact: true })).toBeVisible();
  await actions.getByRole("button", { name: "Super Like", exact: true }).click();
  await expect(preview).toBeHidden();
  expect(dream.requests).toContainEqual({
    method: "POST",
    path: "/api/dream/pairs/intact/answer",
    body: { answer: "b", like: true },
  });

  await projectResults
    .getByRole("button", { name: "View Dream prompt survivor", exact: true })
    .click();
  await actions.getByRole("button", { name: "Pass", exact: true }).click();
  await expect.poll(() => verdicts(dream)).toContain("POST /api/dream/survivor/discard");
});

test("Dream's projects show how they fare, open in detail with Undo, and are created, edited, paused and deleted", async ({
  page,
  isMobile,
}) => {
  await fixtures(page);
  const constraints = { profiles: [], aspects: [], resolutions: [], loras: [], ranges: {} };
  const dream = await serveDream(page, {
    projects: [
      {
        id: "project-coast",
        name: "Coast",
        brief: { description: "Seabirds", styles: "", avoid: "" },
        constraints,
        previous: {
          name: "Coast",
          brief: { description: "Gulls", styles: "", avoid: "" },
          constraints,
          change: "change-1",
        },
        changes: [
          {
            id: "change-1",
            at: stamp,
            by: "chat",
            why: "",
            fields: ["description"],
            text: { description: { before: "Gulls", after: "Seabirds" } },
          },
        ],
      },
    ],
    chats: [{ chat: "chat-harbour", projectId: "project-coast", at: stamp }],
    stats: {
      "project-coast": {
        kept: 3,
        liked: 1,
        missed: 2,
        discarded: 4,
        review: 6.5,
        share: 0.6,
        results: [dreamItem("gull")],
      },
    },
  });
  await page.goto("/dream");
  await showView(page, "Projects");
  const coast = page.getByRole("region", { name: "Coast", exact: true });
  await expect(coast).toContainText("Kept 3");
  await expect(coast).toContainText("Brief Score 6.5/10");
  await expect(
    coast.getByRole("progressbar", { name: "60% of Dream project turns" }),
  ).toBeVisible();

  // The detail view lists a chat's change and its words with Undo, which restores what it replaced.
  await coast.getByRole("button", { name: "Open Coast", exact: true }).click();
  await expect(page).toHaveURL(/\/dream\/projects\/project-coast$/);
  const detail = page.getByRole("dialog", { name: "Coast", exact: true });
  const changes = detail.getByRole("list", { name: "Changes", exact: true });
  await expect(changes).toContainText("Chat · Brief");
  await expect(changes).toContainText("Brief: GullsSeabirds");
  await changes.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(detail.getByRole("region", { name: "Creative Brief", exact: true })).toContainText(
    "Gulls",
  );
  await expect(changes).toContainText("Undone");
  await expect(changes.getByRole("button", { name: "Undo", exact: true })).toBeHidden();
  const taste = detail.getByRole("switch", { name: "Contribute to Taste", exact: true });
  await expect(taste).toBeChecked();
  await detail
    .locator("label")
    .filter({ has: page.getByRole("switch", { name: "Contribute to Taste", exact: true }) })
    .click();
  await expect(taste).not.toBeChecked();
  await expect(changes).toContainText("You · Contribute to Taste");
  expect(dream.requests).toContainEqual({
    method: "PUT",
    path: "/api/dream/projects/project-coast",
    body: { localTaste: true },
  });

  // Its results open the viewer with Dream's verdicts, over the detail view.
  await detail
    .getByRole("region", { name: "Results", exact: true })
    .getByRole("button", { name: "View Dream prompt gull", exact: true })
    .click();
  const viewer = page.getByRole("dialog", { name: "Generation", exact: true });
  await expect(viewer.getByRole("button", { name: "Accept", exact: true })).toBeVisible();
  await viewer.getByRole("button", { name: "Close Generation", exact: true }).click();
  await expect(viewer).toBeHidden();
  await expect(detail).toBeVisible();

  // Its chats each detach.
  const chats = detail.getByRole("region", { name: "Chats", exact: true });
  await chats.getByRole("button", { name: "Detach", exact: true }).click();
  await expect(chats).toContainText("No chats.");
  expect(dream.requests.at(-1)).toMatchObject({
    method: "POST",
    path: "/api/dream/projects/attach",
    body: { chat: "chat-harbour", projectId: null },
  });
  await detail.getByRole("button", { name: "Close", exact: true }).last().click();
  await expect(detail).toBeHidden();
  await expect(page).toHaveURL(/\/dream\/projects$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/dream$/);
  await page.goForward();
  await expect(page).toHaveURL(/\/dream\/projects$/);
  await expect(detail).toBeHidden();

  await page.getByRole("button", { name: "New Project", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "New Project", exact: true });
  await expect(editor.getByRole("button", { name: "Cancel", exact: true })).toHaveCount(0);
  const name = editor.getByRole("textbox", { name: "Name", exact: true });
  const avoid = editor.getByRole("textbox", { name: "Avoid", exact: true });
  const done = editor.getByRole("button", { name: "Done", exact: true });
  const create = editor.getByRole("button", { name: "Create", exact: true });
  if (isMobile) await name.click();
  await name.fill("Harbour");
  if (isMobile) {
    await done.click();
    await expect(create).toBeInViewport();
    await avoid.tap();
  }
  await avoid.fill("people");
  if (isMobile) {
    await expect(avoid).toBeFocused();
    await expect(create).toBeHidden();
    await done.tap();
    await expect(create).toBeInViewport();
  }
  await expect(avoid).toHaveValue("people");
  await useLoras(editor, false);
  const theme = editor.getByRole("combobox", { name: "Animation Theme", exact: true });
  await theme.click();
  await editor.getByRole("option", { name: "Cinematic Camera", exact: true }).click();
  await expect(theme).toHaveValue("Cinematic Camera");
  await create.click();
  await expect(editor).toBeHidden();
  const harbour = page.getByRole("region", { name: "Harbour", exact: true });
  await expect(harbour).toContainText("No LoRAs");
  expect(dream.requests.at(-1)).toMatchObject({
    method: "POST",
    path: "/api/dream/projects",
    body: {
      name: "Harbour",
      brief: { avoid: "people" },
      constraints: { loras: "none" },
      animationTheme: "cinematic",
    },
  });

  await harbour.getByRole("button", { name: "Actions for Harbour", exact: true }).click();
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const edit = page.getByRole("dialog", { name: "Edit Project", exact: true });
  await expect(edit.getByRole("textbox", { name: "Avoid", exact: true })).toHaveValue("people");
  await expect(edit.getByRole("combobox", { name: "Animation Theme", exact: true })).toHaveValue(
    "Cinematic Camera",
  );
  await useLoras(edit, true);
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await expect(edit).toBeHidden();
  await expect(harbour).not.toContainText("No LoRAs");

  const enabled = harbour.getByRole("switch", { name: "Enable Harbour", exact: true });
  await expect(enabled).toBeChecked();
  await enabled.click({ force: true });
  await expect(enabled).not.toBeChecked();
  await expect(harbour).toContainText("Disabled");
  expect(dream.requests.at(-1)).toMatchObject({
    method: "PUT",
    path: "/api/dream/projects/project-2",
    body: { paused: true },
  });

  // Higher Priority switches from the card's menu and shows on the card.
  await harbour.getByRole("button", { name: "Actions for Harbour", exact: true }).click();
  const moreTurns = page.getByRole("menuitemcheckbox", { name: "Higher Priority", exact: true });
  await expect(moreTurns).toHaveAttribute("aria-checked", "false");
  await moreTurns.click();
  await expect(moreTurns).toHaveAttribute("aria-checked", "true");
  expect(dream.requests.at(-1)).toMatchObject({
    method: "PUT",
    path: "/api/dream/projects/project-2",
    body: { favoured: true },
  });
  await page.keyboard.press("Escape");
  await enabled.click({ force: true });
  await expect(harbour).toContainText("Higher Priority");

  // The detail view switches both; the card's menu deletes it.
  await harbour.getByRole("button", { name: "Open Harbour", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Harbour", exact: true });
  await expect(sheet.getByRole("switch", { name: "Enabled", exact: true })).toBeChecked();
  const sheetTurns = sheet.getByRole("switch", { name: "Higher Priority", exact: true });
  await expect(sheetTurns).toBeChecked();
  await sheetTurns.click({ force: true });
  await expect(sheetTurns).not.toBeChecked();
  expect(dream.requests.at(-1)).toMatchObject({
    method: "PUT",
    path: "/api/dream/projects/project-2",
    body: { favoured: false },
  });
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await harbour.getByRole("button", { name: "Actions for Harbour", exact: true }).click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Delete Project", exact: true })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(sheet).toBeHidden();
  await expect(harbour).toBeHidden();
  await expect(page).toHaveURL(/\/dream\/projects$/);
  expect(dream.requests.at(-1)).toMatchObject({
    method: "DELETE",
    path: "/api/dream/projects/project-2",
  });

  // A project that no longer exists says so.
  await page.goto("/dream/projects/project-2");
  const gone = page.getByRole("dialog", { name: "Project", exact: true });
  await expect(gone).toContainText("That project no longer exists.");
  await gone.getByRole("button", { name: "Close", exact: true }).last().click();
  await expect(gone).toBeHidden();
});

test("New Project suggests an empty brief field and Undo restores it", async ({
  page,
  isMobile,
}) => {
  await fixtures(page);
  await serveDream(page);
  const requests: unknown[] = [];
  await page.route("**/api/assistant/project-brief", (route) => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ json: { text: "Soft morning light by the harbour." } });
  });
  await page.goto("/dream/projects");
  // The empty view explains projects; New Project stays in the toolbar.
  await expect(
    page.getByText(
      "Create a project to steer Dream with a brief, pinned cards, and generation limits.",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "New Project", exact: true })).toHaveCount(1);
  await page.getByRole("button", { name: "New Project", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "New Project", exact: true });
  const name = editor.getByRole("textbox", { name: "Name", exact: true });
  if (isMobile) await name.click();
  await name.fill("Harbour Study");
  if (isMobile) await editor.getByRole("button", { name: "Done", exact: true }).click();
  // A single AI option runs at once; the menu returns with Undo while the proposal stands.
  await editor.getByRole("button", { name: "Suggest Style", exact: true }).click();
  await expect(editor.getByRole("status")).toHaveText("Suggested");
  await expect(editor.getByRole("textbox", { name: "Style", exact: true })).toHaveValue(
    "Soft morning light by the harbour.",
  );
  expect(requests).toEqual([
    {
      name: "Harbour Study",
      field: "styles",
      brief: { description: "", styles: "", avoid: "" },
    },
  ]);
  await editor.getByRole("button", { name: "AI for Style", exact: true }).click();
  await page.getByRole("menuitem", { name: "Undo", exact: true }).click();
  await expect(editor.getByRole("status")).toHaveCount(0);
});

test("The Inbox accepts, edits then accepts, declines with or without a reason and clears Dream's proposals", async ({
  page,
  isMobile,
}) => {
  await fixtures(page);
  const constraints = { profiles: [], aspects: [], resolutions: [], loras: [], ranges: {} };
  const proposal = (id: string, kind: string, title: string, change: object, extra = {}) => ({
    id,
    kind,
    title,
    why: `Why ${title}.`,
    at: stamp,
    change,
    evidence: [],
    ...extra,
  });
  const dream = await serveDream(page, {
    projects: [
      {
        id: "coast",
        name: "Coast",
        brief: { description: "gulls", styles: "film grain, cold light", avoid: "" },
        constraints,
      },
    ],
    proposals: [
      proposal("waist", "rule", "Add a Rule", { rule: "always a clearly narrow waist" }),
      proposal(
        "light",
        "brief",
        "Warmer Light for Coast",
        { brief: { styles: "film grain, warm dusk light" } },
        { projectId: "coast", evidence: [dreamItem("dusk")] },
      ),
      proposal("pause", "pacing", "Pause Coast", { paused: true }, { projectId: "coast" }),
      proposal("mara", "card", "Mara", {
        card: { kind: "characters", name: "Mara", description: "red hair" },
      }),
      proposal("shoes", "rule", "Add Another Rule", { rule: "flat shoes" }),
    ],
  });
  await page.goto("/dream/projects");
  await expect(
    page.getByRole("region", { name: "Dream Suggestions (5)", exact: true }),
  ).toBeVisible();

  // A rule joins Settings › Taste, with Undo.
  const rule = page.getByRole("article", { name: "Add a Rule", exact: true });
  await rule.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(rule).toBeHidden();
  await expect(page.getByText("Accepted Add a Rule", { exact: true })).toBeVisible();

  // A brief edit shows its words changed, and Edit changes them before accepting.
  const light = page.getByRole("article", { name: "Warmer Light for Coast", exact: true });
  await expect(light.getByText("cold", { exact: true })).toBeVisible();
  await expect(light.getByText("warm dusk", { exact: true })).toBeVisible();
  await expect(light.getByRole("button", { name: /^Preview / })).toHaveCount(1);
  await expect(
    page.getByRole("article", { name: "Pause Coast" }).getByRole("button", { name: "Edit" }),
  ).toBeHidden();
  await light.getByRole("button", { name: "Edit", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Warmer Light for Coast", exact: true });
  await fillBox(editor, "Style", "film grain, dusk", isMobile);
  await editor.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(editor).toBeHidden();
  expect(dream.requests.at(-1)).toEqual({
    method: "POST",
    path: "/api/dream/inbox/light/accept",
    body: { change: { brief: { styles: "film grain, dusk" } } },
  });
  await expect(page.getByRole("region", { name: "Coast", exact: true })).toContainText(
    "film grain, dusk",
  );

  // Decline acts at once; holding it, or its context menu, asks for a reason that teaches Dream.
  await page
    .getByRole("article", { name: "Pause Coast", exact: true })
    .getByRole("button", { name: "Decline", exact: true })
    .press("Shift+F10");
  const decline = page.getByRole("dialog", { name: "Decline", exact: true });
  await fillBox(decline, "Reason", "Coast is new", isMobile);
  await decline.getByRole("button", { name: "Decline", exact: true }).click();
  await expect(decline).toBeHidden();
  expect(dream.requests.at(-1)).toEqual({
    method: "POST",
    path: "/api/dream/inbox/pause/dismiss",
    body: { reason: "Coast is new" },
  });
  const mara = page.getByRole("article", { name: "Mara", exact: true });
  await mara.getByRole("button", { name: "Decline", exact: true }).click();
  await expect(mara).toBeHidden();
  await expect(page.getByRole("dialog", { name: "Decline", exact: true })).toHaveCount(0);
  expect(dream.requests.at(-1)).toEqual({
    method: "POST",
    path: "/api/dream/inbox/mara/dismiss",
    body: {},
  });
  // Its banner's Undo brings the proposal back; declining again stands.
  const declined = page.getByRole("alert").filter({ hasText: "Declined Mara" });
  await declined.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(mara).toBeVisible();
  expect(dream.requests.at(-1)).toEqual({
    method: "POST",
    path: "/api/dream/inbox/mara/undo",
    body: {},
  });
  await mara.getByRole("button", { name: "Decline", exact: true }).click();
  await expect(mara).toBeHidden();

  // Clearing Suggestions still asks first.
  await page
    .getByRole("region", { name: "Dream Suggestions (1)", exact: true })
    .getByRole("button", { name: "Clear Suggestions", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "Clear Suggestions", exact: true })
    .getByRole("button", { name: "Clear", exact: true })
    .click();
  await expect(page.getByRole("region", { name: /^Dream Suggestions/ })).toBeHidden();
  expect(dream.requests.at(-1)).toEqual({
    method: "POST",
    path: "/api/dream/inbox/clear",
    body: {},
  });
});

test("Projects shows and accepts new card proposals while the Inbox stays open @shared", async ({
  page,
}) => {
  await page.clock.install();
  await fixtures(page);
  const dream = await serveDream(page);
  await page.goto("/dream/projects");
  await expect(
    page.getByText(
      "Create a project to steer Dream with a brief, pinned cards, and generation limits.",
      { exact: true },
    ),
  ).toBeVisible();

  const cards = [
    { kind: "characters", name: "Mara", description: "Red hair and freckles" },
    { kind: "outfits", name: "Green Cloak", description: "A long wool cloak" },
    { kind: "scenes", name: "Harbour", description: "A harbour at dusk" },
  ];
  dream.proposals = cards.map((card) => ({
    id: card.kind,
    kind: "card",
    title: card.name,
    why: "In two images you liked",
    at: stamp,
    change: { card },
    evidence: [dreamItem("first"), dreamItem("second")],
  }));
  await page.clock.fastForward("02:00");
  const inbox = page.getByRole("region", { name: "Dream Suggestions (3)", exact: true });
  await expect(inbox).toBeVisible();

  for (const card of cards) {
    const proposal = page.getByRole("article", { name: card.name, exact: true });
    await expect(proposal).toContainText(card.description);
    await expect(proposal.getByRole("button", { name: /^Preview / })).toHaveCount(2);
    await proposal.getByRole("button", { name: "Accept", exact: true }).click();
    await expect(proposal).toBeHidden();
    expect(dream.requests.at(-1)).toEqual({
      method: "POST",
      path: `/api/dream/inbox/${card.kind}/accept`,
      body: {},
    });
  }
  await expect(
    page.getByText(
      "Create a project to steer Dream with a brief, pinned cards, and generation limits.",
      { exact: true },
    ),
  ).toBeVisible();
});

test("Dream autoplays silently when sound is blocked and lets the viewer choose a comparison side", async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => {
    let playRequested = false;
    document.addEventListener(
      "click",
      (event) => {
        const target = event.target as Element;
        if (target.closest("button")?.getAttribute("aria-label") === "Unmute") playRequested = true;
      },
      true,
    );
    HTMLMediaElement.prototype.play = function () {
      if (!playRequested && !this.muted)
        return Promise.reject(new DOMException("Autoplay blocked", "NotAllowedError"));
      this.dataset.playing = "true";
      return Promise.resolve();
    };
  });
  await fixtures(page);
  const format = testInfo.project.use.browserName === "webkit" ? "mp4" : "webm";
  const clip = readFileSync(new URL(`./media/dream-preview.${format}`, import.meta.url), "base64");
  const video = (id: string) =>
    dreamItem(id, {
      type: "video",
      url: `data:video/${format};base64,${clip}#${id}`,
      width: 32,
      height: 18,
    });
  await serveDream(page, {
    unseen: [
      ...comparison("video", "Which Video?", video("video-a"), video("video-b")),
      ...comparison("next", "Which Video?", video("next-a"), video("next-b")),
    ],
  });
  await page.goto("/dream");
  await showMedia(page, "Videos");
  const pair = page.getByRole("group", { name: "Which Video?", exact: true });
  const playerA = pair.locator("video").first();
  const playerB = pair.locator("video").last();
  await expect(pair.locator("video")).toHaveCount(2);
  await expect(page.locator("video")).toHaveCount(2);
  await expect(playerA).toHaveJSProperty("muted", true);
  await expect(playerB).toHaveJSProperty("muted", true);
  await expect(playerA).toHaveAttribute("data-playing", "true");
  await expect(playerB).toHaveAttribute("data-playing", "true");
  await expect(pair.getByRole("button", { name: "Play", exact: true })).toBeHidden();
  await pair.getByRole("button", { name: "Unmute", exact: true }).click();
  await expect(playerA).toHaveJSProperty("muted", false);

  await pair.getByText("Audio B", { exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Generation", exact: true })).toHaveCount(0);
  await expect(playerA).toHaveJSProperty("muted", true);
  await expect(playerB).toHaveJSProperty("muted", false);
  await pair.getByRole("button", { name: "Mute", exact: true }).click();
  await expect(playerB).toHaveJSProperty("muted", true);

  await playerB.evaluate((video) => (video.dataset.playerIdentity = "comparison-b"));
  await pair.getByRole("button", { name: "View B · Later", exact: true }).click();
  const viewer = page.getByRole("dialog", { name: "Generation" });
  await expect(page.locator("video")).toHaveCount(1);
  const player = viewer.locator("video");
  await expect(player).toHaveAttribute("aria-label", "Dream prompt video-b");
  await expect(player).toHaveAttribute("data-player-identity", "comparison-b");
  await expect(player).toHaveJSProperty("muted", true);
  const unmute = viewer.getByRole("button", { name: "Unmute", exact: true });
  const stage = (await player.boundingBox())!;
  const corner = (await unmute.boundingBox())!;
  expect(corner.x + corner.width).toBeGreaterThan(stage.x + stage.width * 0.75);
  expect(corner.y + corner.height).toBeGreaterThan(stage.y + stage.height * 0.75);
  await unmute.click();
  await expect(player).toHaveJSProperty("muted", false);
  await viewer.getByRole("button", { name: "Close Generation", exact: true }).click();
  await expect(playerB).toHaveAttribute("data-player-identity", "comparison-b");
  await expect(playerA).toHaveJSProperty("muted", true);
  await expect(playerB).toHaveJSProperty("muted", false);
});

for (const surface of ["Gallery", "Gallery Review"] as const) {
  test(`${surface} retries a video when the media connection returns`, async ({
    page,
  }, testInfo) => {
    const state = await fixtures(page);
    const format = testInfo.project.use.browserName === "webkit" ? "mp4" : "webm";
    const clip = readFileSync(new URL(`./media/dream-preview.${format}`, import.meta.url));
    const url = `/test-media/review-retry.${format}`;
    state.gallery.push({
      ...dreamItem("review-retry", { type: "video", url, width: 32, height: 18 }),
      dream: undefined,
    });
    let available = false;
    await page.route(`**${url}`, (route) => {
      if (!available) return route.abort("failed");
      const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? "");
      const contentType = `video/${format}`;
      if (!range) return route.fulfill({ contentType, body: clip });
      const start = Number(range[1]);
      const end = Math.min(Number(range[2] || clip.length - 1), clip.length - 1);
      return route.fulfill({
        status: 206,
        contentType,
        headers: {
          "content-range": `bytes ${start}-${end}/${clip.length}`,
          "accept-ranges": "bytes",
        },
        body: clip.subarray(start, end + 1),
      });
    });
    const review = surface === "Gallery Review";
    await page.goto(review ? "/videos/review" : "/videos/review-retry");
    const card = review
      ? page.getByRole("group", { name: "Current Gallery Video" })
      : page.getByRole("dialog", { name: "Generation", exact: true });
    const controls = card.getByRole("group", { name: "Video Controls", exact: true });
    const play = review
      ? controls.getByRole("button", { name: "Play", exact: true })
      : card.getByRole("button", { name: "Play", exact: true }).filter({ hasText: "Play" });
    await expect(play).toBeVisible();
    available = true;
    await play.click();
    const player = card.locator("video");
    await expect(player).toBeVisible();
    await expect(player).toHaveJSProperty("paused", false);
    await expect(card.getByRole("slider", { name: "Video Progress", exact: true })).toBeEnabled();
  });
}

test("Dream keeps the player when a video poster and description arrive", async ({
  page,
}, testInfo) => {
  await page.clock.install();
  await fixtures(page);
  const format = testInfo.project.use.browserName === "webkit" ? "mp4" : "webm";
  const clip = readFileSync(new URL(`./media/dream-preview.${format}`, import.meta.url), "base64");
  const item = dreamItem("updated-video-metadata", {
    type: "video",
    url: `data:video/${format};base64,${clip}`,
    width: 32,
    height: 18,
  });
  const dream = await serveDream(page, { unseen: [item] });
  await page.goto("/dream");
  await showMedia(page, "Videos");
  const card = current(page);
  const player = card.locator("video");
  const progress = card.getByRole("slider", { name: "Video Progress", exact: true });
  await expect(progress).toBeEnabled();
  await expect(player).toHaveJSProperty("paused", false);
  await card.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(player).toHaveJSProperty("paused", true);
  await progress.press("Home");
  await progress.press("ArrowRight");
  await expect
    .poll(() => player.evaluate((element: HTMLVideoElement) => element.currentTime))
    .toBeGreaterThan(0);
  const pausedAt = await player.evaluate((element: HTMLVideoElement) => {
    element.dataset.playerIdentity = "before-metadata";
    return element.currentTime;
  });

  dream.unseen[0] = { ...item, prompt: "Updated description", thumbnailUrl: "/updated-poster.png" };
  await page.clock.fastForward("00:20");
  await expect(player).toHaveAttribute("aria-label", "Updated description");
  await expect(player).toHaveAttribute("poster", "/updated-poster.png");
  await expect(player).toHaveAttribute("data-player-identity", "before-metadata");
  await expect(player).toHaveJSProperty("paused", true);
  expect(await player.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeCloseTo(
    pausedAt,
    2,
  );
  await expect(progress).toBeEnabled();
});

for (const surface of ["Dream", "Gallery Review"] as const) {
  test(`${surface} keeps the same player and playhead through fullscreen and Back`, async ({
    page,
    isMobile,
  }, testInfo) => {
    const state = await fixtures(page);
    const format = testInfo.project.use.browserName === "webkit" ? "mp4" : "webm";
    const clip = readFileSync(
      new URL(`./media/dream-preview.${format}`, import.meta.url),
      "base64",
    );
    const item = dreamItem("shared-player", {
      type: "video",
      title: "River Under Evening Light",
      url: `data:video/${format};base64,${clip}`,
      width: 32,
      height: 18,
      settings: { profileName: "Fixture Motion", duration: 5 },
    });
    if (surface === "Dream") {
      await serveDream(page, { unseen: [item] });
      await page.goto("/dream");
      await showMedia(page, "Videos");
    } else {
      state.gallery.push({ ...item, dream: undefined });
      await page.goto("/videos/review");
    }

    const card =
      surface === "Dream"
        ? current(page)
        : page.getByRole("group", { name: "Current Gallery Video" });
    const player = card.locator("video");
    const controls = card.getByRole("group", { name: "Video Controls", exact: true });
    const caption = card.getByRole("group", { name: "Result Caption", exact: true });
    const heading = caption.getByText("River Under Evening Light", { exact: true }).locator("..");
    const info = caption.getByText("Fixture Motion · 32 × 18 · 5 s", { exact: true });
    await expect
      .poll(async () => {
        const [title, subtitle, buttons] = await Promise.all([
          heading.boundingBox(),
          info.boundingBox(),
          controls.boundingBox(),
        ]);
        return Boolean(
          title &&
          subtitle &&
          buttons &&
          title.x + title.width >= buttons.x + buttons.width - 1 &&
          title.y + title.height <= buttons.y + 1 &&
          Math.abs(subtitle.y + subtitle.height / 2 - buttons.y - buttons.height / 2) < 2,
        );
      })
      .toBe(true);
    await expect(card.getByText("5 s", { exact: true })).toHaveCount(0);
    const progress = card.getByRole("slider", { name: "Video Progress", exact: true });
    const bottomGap = async (slider: Locator, media: Locator) => {
      const [track, frame] = await Promise.all([slider.boundingBox(), media.boundingBox()]);
      return track && frame ? Math.abs(track.y + track.height - frame.y - frame.height) : Infinity;
    };
    await expect(progress).toBeEnabled();
    await expect.poll(() => bottomGap(progress, card)).toBeLessThan(2);
    await expect(player).toHaveJSProperty("paused", false);
    await controls.getByRole("button", { name: "Pause", exact: true }).click();
    await expect(player).toHaveJSProperty("paused", true);
    await progress.press("Home");
    const track = (await progress.boundingBox())!;
    if (isMobile) await page.touchscreen.tap(track.x + track.width / 2, track.y + track.height / 2);
    else await progress.click({ position: { x: track.width / 2, y: track.height / 2 } });
    await expect
      .poll(() => player.evaluate((video: HTMLVideoElement) => video.currentTime))
      .toBeGreaterThan(0);
    const pausedAt = await player.evaluate((video: HTMLVideoElement) => {
      video.dataset.playerIdentity = "opened-in-deck";
      video.addEventListener("loadstart", () => (video.dataset.reloaded = "true"));
      return video.currentTime;
    });

    await card.getByRole("button", { name: "View", exact: true }).click();
    const preview = page.getByRole("dialog", { name: "Generation", exact: true });
    const fullscreen = preview.locator("video");
    const fullscreenCaption = preview.getByRole("group", { name: "Result Caption", exact: true });
    if (surface === "Dream") {
      await expect(
        fullscreenCaption.getByText("River Under Evening Light", { exact: true }),
      ).toBeVisible();
      await expect(fullscreen.locator("..")).toHaveAttribute("data-align-top", "true");
    } else {
      await expect(fullscreenCaption).toHaveCount(0);
      await expect(fullscreen.locator("..")).not.toHaveAttribute("data-align-top");
    }
    await expect(fullscreen).toHaveAttribute("data-player-identity", "opened-in-deck");
    await expect(fullscreen).toHaveJSProperty("paused", true);
    expect(await fullscreen.evaluate((video: HTMLVideoElement) => video.currentTime)).toBeCloseTo(
      pausedAt,
      2,
    );
    const fullscreenProgress = preview.getByRole("slider", { name: "Video Progress", exact: true });
    await expect(fullscreenProgress).toBeEnabled();
    await expect
      .poll(() => bottomGap(fullscreenProgress, preview.locator('[data-full="true"]')))
      .toBeLessThan(2);
    await preview
      .getByRole("group", { name: "Video Controls", exact: true })
      .getByRole("button", { name: "Play", exact: true })
      .click();
    await expect(fullscreen).toHaveJSProperty("paused", false);
    await fullscreen.evaluate((video) =>
      video.addEventListener("pause", () => (video.dataset.pausedOnClose = "true")),
    );
    await preview.getByRole("button", { name: "Close Generation", exact: true }).click();
    await expect(player).toHaveAttribute("data-player-identity", "opened-in-deck");
    await expect(player).toHaveJSProperty("paused", false);
    await expect(player).not.toHaveAttribute("data-reloaded", "true");
    await expect(player).not.toHaveAttribute("data-paused-on-close", "true");
  });
}

test("Dream keeps Images and Videos separate through deck, preview, history and discards", async ({
  page,
  isMobile,
}, testInfo) => {
  await fixtures(page);
  const format = testInfo.project.use.browserName === "webkit" ? "mp4" : "webm";
  const clip = readFileSync(new URL(`./media/dream-preview.${format}`, import.meta.url), "base64");
  const video = (id: string) =>
    dreamItem(id, {
      type: "video",
      url: `data:video/${format};base64,${clip}#${id}`,
      width: 32,
      height: 18,
      title: id === "video-a" ? "River at Dawn" : "River at Dusk",
      settings: {
        profileName: id === "video-a" ? "Video Profile A" : "Video Profile B",
        duration: 3,
      },
    });
  const dream = await serveDream(page, {
    unseen: [
      ...comparison("image-pair", "Which Image?", dreamItem("image-a"), dreamItem("image-b")),
      ...comparison("video-pair", "Which Video?", video("video-a"), video("video-b")),
    ],
    discarded: [dreamItem("discard-image"), video("discard-video")],
    history: [
      { at: stamp, action: "Accepted", item: { title: "Image History", media: "image" } },
      { at: stamp, action: "Accepted", item: { title: "Video History", media: "video" } },
    ],
  });
  await page.goto("/dream");
  await expect(page.getByRole("group", { name: "Which Image?", exact: true })).toBeVisible();
  await showMedia(page, "Videos");
  await expect(page.getByRole("radio", { name: "Videos (1)", exact: true })).toBeChecked();
  const pair = page.getByRole("group", { name: "Which Video?", exact: true });
  await pair.getByRole("button", { name: "View A · Earlier", exact: true }).click();
  const viewer = page.getByRole("dialog", { name: "Generation", exact: true });
  await expect(viewer).toBeVisible();
  const player = viewer.locator("video");
  const close = viewer.getByRole("button", { name: "Close Generation", exact: true });
  await expect(player).toHaveCount(1);
  await expect(player).toHaveAttribute("aria-label", "Dream prompt video-a");
  await expect(player).toHaveAttribute("src", /#video-a$/);
  await expect(player).toHaveJSProperty("videoWidth", 32);
  await expect(player).toHaveJSProperty("paused", false);
  const details = await previewDetails(viewer, isMobile);
  await expect(details).toContainText("Dream prompt video-a");
  await expect(details).toContainText("Video Profile A");
  if (isMobile) {
    await page.keyboard.press("Escape");
    await expect(details).toBeHidden();
    await expect(viewer).toBeVisible();
  }
  await close.press("ArrowRight");
  await expect(player).toHaveAttribute("aria-label", "Dream prompt video-b");
  await expect(player).toHaveAttribute("src", /#video-b$/);
  await expect(player).toHaveJSProperty("videoWidth", 32);
  await expect(player).toHaveJSProperty("paused", false);
  const nextDetails = await previewDetails(viewer, isMobile);
  await expect(nextDetails).toContainText("Dream prompt video-b");
  await expect(nextDetails).toContainText("Video Profile B");
  await expect(nextDetails).not.toContainText("Dream prompt video-a");
  await closeDetails(viewer, nextDetails, isMobile);
  expect(dream.requests).toEqual([]);
  await close.click();
  await expect(pair.getByRole("button", { name: "View B · Later", exact: true })).toBeFocused();
  await showView(page, "History");
  await expect(page.getByText("Video History", { exact: true })).toBeVisible();
  await expect(page.getByText("Image History", { exact: true })).toBeHidden();
  await showView(page, "Discards");
  await expect(
    page.getByRole("button", { name: "View Dream prompt discard-video", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "View Dream prompt discard-image", exact: true }),
  ).toBeHidden();
  await page.reload();
  await expect(page.getByRole("radio", { name: /^Videos\b/ })).toBeChecked();
  await showView(page, "Dream");
  await expect(pair).toBeVisible();
  await page.getByRole("button", { name: "B", exact: true }).click();
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeEnabled();
  await showView(page, "History");
  await expect
    .poll(() => dream.requests)
    .toEqual([
      {
        method: "POST",
        path: "/api/dream/pairs/video-pair/answer",
        body: { answer: "b" },
      },
    ]);
});

test("new Dream generations follow the active comparison and survive Undo @shared", async ({
  page,
}) => {
  await fixtures(page);
  const dated = (id: string, day: number) =>
    dreamItem(id, {
      createdAt: `2026-11-${String(day).padStart(2, "0")}T00:00:00.000Z`,
    });
  const pair = (id: string, day: number) =>
    [0, 1].map((side) => {
      const item = dated(`${id}-${side}`, day);
      return {
        ...item,
        dream: { ...item.dream, pair: { id, side, question: `Which ${id}?`, label: String(side) } },
      };
    });
  const dream = await serveDream(page, {
    unseen: [dated("old", 1), dated("middle", 5), ...pair("original", 10)],
  });
  await page.goto("/dream");
  const original = page.getByRole("group", { name: "Which original?", exact: true });
  await expect(original).toBeVisible();
  dream.unseen.push(dated("latest", 16), ...pair("arrived", 15));
  // A settings reply refreshes the unseen pool without waiting for the polling interval.
  const refreshed = page.waitForResponse(
    (response) => response.url().endsWith("/api/dream/settings") && response.ok(),
  );
  await page.getByRole("button", { name: "Pause Dream", exact: true }).click();
  await refreshed;
  await expect(original).toBeVisible();
  await page.getByRole("button", { name: "A", exact: true }).click();
  await expect(
    current(page).getByRole("img", { name: "Dream prompt latest", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(original).toBeVisible();
  await expect
    .poll(() =>
      dream.requests
        .map((request) => request.path)
        .filter((path) => path.includes("/answer") || path.endsWith("/undo")),
    )
    .toEqual(["/api/dream/pairs/original/answer", "/api/dream/undo"]);
  await page.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(
    current(page).getByRole("img", { name: "Dream prompt latest", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(page.getByRole("group", { name: "Which arrived?", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(
    current(page).getByRole("img", { name: "Dream prompt middle", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(
    current(page).getByRole("img", { name: "Dream prompt old", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(page.getByText("Dream is paused.", { exact: true })).toBeVisible();
});

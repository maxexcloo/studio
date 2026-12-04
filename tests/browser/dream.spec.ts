import { type Locator, type Page, expect, test } from "@playwright/test";

import { dreamItem, fixtures, section, serveDream, stamp } from "./fixtures";
import { readVideoClip } from "./media/video";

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

/** Shows one side of a comparison or set alone, from its thumbnail. */
async function showSide(page: Page, name: string) {
  const tab = page.getByRole("tab", { name, exact: true });
  if (!(await tab.isVisible())) await page.keyboard.press("z");
  await tab.click();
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
          arm: "explore:lora",
          why: "Testing Ink Wash · A familiar scene in quieter light.",
          brief: "Mist on the harbour's edge",
          inputs: { tasteOff: true },
        },
      }),
    ],
  });
  await page.goto("/images");
  await page.getByRole("link", { name: "Dream", exact: true }).click();
  await expect(page).toHaveURL(/\/dream$/);
  // The Dream header keeps the title and caption above the media.
  const header = page.getByRole("group", { name: "Result Header", exact: true });
  await expect(header.getByText("Dream Prompt One", { exact: true })).toBeVisible();
  await expect(header.getByText(/1600 × 900/)).toBeVisible();
  const caption = page.getByRole("group", { name: "Result Caption", exact: true });
  await expect(caption).toContainText("New idea");
  await expect(caption).toContainText("The harbour at dusk");
  const image = current(page).getByRole("img", { name: "Dream prompt one", exact: true });
  await expect(image).toBeVisible();
  await expect(async () => {
    const [media, title, description] = await Promise.all([
      image.boundingBox(),
      header.boundingBox(),
      caption.boundingBox(),
    ]);
    if (!media || !title || !description)
      throw new Error("The Dream card has not finished laying out.");
    expect(title.y + title.height).toBeLessThanOrEqual(media.y + 1);
    expect(description.y + description.height).toBeLessThanOrEqual(media.y + 1);
  }).toPass();

  // Undo stands before the card's round verdict buttons.
  const bar = page.getByRole("group", { name: "Dream Actions" });
  await expectActions(bar, ["Undo", "Report", "Pass", "Like", "Accept", "Animate", "AI"]);
  // The verdicts and supporting actions share one size.
  const sizes = await bar.getByRole("button").evaluateAll((buttons) =>
    buttons.map((button) => {
      const { width, height } = button.getBoundingClientRect();
      return `${Math.round(width)}×${Math.round(height)}`;
    }),
  );
  expect(new Set(sizes).size).toBe(1);
  const undo = page.getByRole("button", { name: "Undo", exact: true });
  await expect(undo).toBeDisabled();
  // The square card after the wide one keeps the same box, so neither it nor the buttons move.
  const boxes = async () => [await current(page).boundingBox(), await bar.boundingBox()];
  const steady = await boxes();
  await page.keyboard.press("a");
  await expect(
    current(page).getByRole("img", { name: "Dream prompt two", exact: true }),
  ).toBeVisible();
  await expect.poll(boxes).toEqual(steady);
  await undo.click();
  await expect(
    current(page).getByRole("img", { name: "Dream prompt one", exact: true }),
  ).toBeVisible();
  await expect(undo).toBeDisabled();
  await page.keyboard.press("a");
  await expect(
    current(page).getByRole("img", { name: "Dream prompt two", exact: true }),
  ).toBeVisible();
  // U undoes from the keyboard too.
  await page.keyboard.press("u");
  await expect(
    current(page).getByRole("img", { name: "Dream prompt one", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("a");
  await expect(
    current(page).getByRole("img", { name: "Dream prompt two", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("x");
  await expect(
    current(page).getByRole("img", { name: "Dream prompt three", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("f");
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

  // Details shows the card's full text, and the pill still judges it.
  const preview = page.locator("body");
  const details = await previewDetails(preview, isMobile);
  await expect(details).toContainText("New ground");
  await expect(details).toContainText("Testing Ink Wash · A familiar scene in quieter light.");
  await expect(details).toContainText("Taste was off when this idea was written.");
  await expect(details.getByRole("link", { name: "View Taste" })).toHaveAttribute(
    "href",
    "/settings#taste",
  );
  await expect(details.getByText("Mist on the harbour's edge", { exact: true })).toBeVisible();
  await expect(details.getByText("Dream prompt five", { exact: true }).last()).toBeVisible();
  await closeDetails(preview, details, isMobile);
  await bar.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(page.getByText("Nothing new yet.", { exact: true })).toBeVisible();
  // F likes: it accepts the result and rates it Liked.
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

test("Dream keeps separate Images and Videos with Undo, and Review opens Gallery Review", async ({
  page,
}) => {
  await fixtures(page);
  await serveDream(page, {
    unseen: [dreamItem("last-image"), dreamItem("last-video", { type: "video" })],
  });
  await page.goto("/dream");
  const header = page.getByRole("group", { name: "Result Header", exact: true });
  await expect(current(page)).toBeVisible();
  await expect(header.getByText("Dream Prompt Last-Image", { exact: true })).toBeVisible();
  await expect(page.getByRole("radio", { name: "Images (1)", exact: true })).toBeChecked();
  await page.getByRole("button", { name: "Accept", exact: true }).click();
  const undo = page.getByRole("button", { name: "Undo", exact: true });
  await expect(page.getByText("Nothing new yet.", { exact: true })).toBeVisible();

  await showMedia(page, "Videos");
  await expect(header.getByText("Dream Prompt Last-Video", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(page.getByText("Nothing new yet.", { exact: true })).toBeVisible();
  await undo.click();
  await expect(header.getByText("Dream Prompt Last-Video", { exact: true })).toBeVisible();
  await showMedia(page, "Images");
  await undo.click();
  await expect(header.getByText("Dream Prompt Last-Image", { exact: true })).toBeVisible();

  await showMedia(page, "Videos");
  await showView(page, "Review");
  await expect(page).toHaveURL(/\/videos\/review$/);
  await expect(page.getByRole("region", { name: "Review", exact: true })).toBeVisible();
});

test("Gallery Review scopes templates and applies the saved Review Prompt choice", async ({
  page,
}) => {
  const state = await fixtures(page);
  state.gallery.push(
    dreamItem("bird", { dream: undefined, settings: { profileId: "image:test", seed: 717 } }),
  );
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
  await page.goto("/images/review");
  const suggest = page
    .getByRole("group", { name: "Rating Actions" })
    .getByRole("button", { name: "AI", exact: true });
  for (const choice of choices) {
    await suggest.click();
    const row = (name: string) => page.getByRole("menuitem", { name, exact: true });
    const review = row("Review Prompt");
    if (choice.id === "recreate-scene") {
      await review.click();
      await expect(review).toHaveAttribute("aria-checked", "true");
    }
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
  const state = await fixtures(page);
  state.gallery.push(dreamItem("harbour", { dream: undefined, jobId: undefined, prompt: "" }));
  const asked: any[] = [];
  await page.route("**/api/suggestions", (route) => {
    const body = route.request().postDataJSON();
    if (body.surface === "composer") return route.fallback();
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
  await page.goto("/images/review");
  const actions = page.getByRole("group", { name: "Rating Actions" });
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

test("Video duration sits in the top-left corner of Gallery, Dream and Discards", async ({
  page,
}) => {
  const state = await fixtures(page);
  const video = dreamItem("duration-video", {
    type: "video",
    url: "/test-media/clip.mp4",
    prompt: "A joined clockmaker video",
    settings: { profileId: "video:test", duration: 5 },
    playbackDurationMs: 10460,
  });
  const discarded = {
    ...video,
    id: "long-video",
    jobId: "job-long-video",
    prompt: "A long video",
    playbackDurationMs: 65000,
  };
  state.gallery.push({ ...video, dream: undefined });
  await serveDream(page, { unseen: [video], discarded: [discarded] });

  async function expectTopLeft(card: Locator, label: string) {
    const badge = card.getByText(label, { exact: true });
    await expect(badge).toBeVisible();
    await expect
      .poll(async () => {
        const [frame, duration] = await Promise.all([card.boundingBox(), badge.boundingBox()]);
        if (!frame || !duration) return false;
        const x = duration.x - frame.x;
        const y = duration.y - frame.y;
        return x >= 0 && x < 24 && y >= 0 && y < 24;
      })
      .toBe(true);
  }

  await page.goto("/videos");
  await expectTopLeft(
    page.getByRole("button", { name: "Open video: Joined Clockmaker Video", exact: true }),
    "10.5 s",
  );
  await page.goto("/dream");
  await showMedia(page, "Videos");
  const header = page.getByRole("group", { name: "Result Header", exact: true });
  await expect(header.getByText("10.5 s", { exact: true })).toBeVisible();
  await expect(header.getByText("Joined Clockmaker Video", { exact: true })).toBeVisible();
  await showView(page, "Discards");
  await expectTopLeft(page.getByRole("button", { name: "View A long video", exact: true }), "1:05");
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

test("Undo steps back through Pass, Like and Accept @shared", async ({ page }) => {
  await fixtures(page);
  const dream = await serveDream(page, {
    unseen: ["one", "two", "three", "four"].map((id) => dreamItem(id)),
  });
  await page.goto("/dream");
  const bar = page.getByRole("group", { name: "Dream Actions" });
  const undo = page.getByRole("button", { name: "Undo", exact: true });
  for (const [name, next] of [
    ["Pass", "two"],
    ["Like", "three"],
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
    ).toHaveText(["Animate", "Edit", "Recreate", "Pass", "Like", "Accept"]);
  await dreamAction(page, "Accept");
  await expect(viewer.getByRole("img", { name: "Dream prompt shore" })).toBeVisible();
  await dreamAction(page, "Pass");
  await expect(viewer.getByRole("img", { name: "Dream prompt street" })).toBeVisible();
  await dreamAction(page, "Like");
  await expect(viewer).toBeHidden();
  await expect(beach.getByText(/ New$/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^View Dream prompt/ })).toHaveCount(0);
  expect(verdicts(dream)).toEqual([
    "POST /api/dream/wave/keep",
    "POST /api/dream/shore/discard",
    "POST /api/gallery/favorite",
  ]);
});

test("On a phone held sideways, the card and its verdicts fit the short screen", async ({
  page,
}, testInfo) => {
  test.skip(!testInfo.project.use.isMobile, "Only touch screens hold a phone sideways.");
  const state = await fixtures(page);
  state.gallery.push(dreamItem("one", { dream: undefined }));
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto("/images/review");
  await expect(page.locator(":root")).toHaveAttribute("data-phone", "sideways");
  const current = page.getByRole("group", { name: "Current Gallery Image", exact: true });
  const image = current.getByRole("img", { name: "Dream prompt one" });
  const resultCaption = current.getByRole("group", { name: "Result Caption", exact: true });
  const likeButton = page.getByRole("button", { name: "Like", exact: true });
  await expect(image).toBeVisible();
  await expect(async () => {
    const [media, caption, like] = await Promise.all([
      image.boundingBox(),
      resultCaption.boundingBox(),
      likeButton.boundingBox(),
    ]);
    if (!media || !caption || !like) throw new Error("The Dream card has not finished laying out.");
    expect(caption.y).toBeGreaterThanOrEqual(media.y + media.height - 1);
    expect(like.y + like.height).toBeLessThanOrEqual(390);
  }).toPass({ timeout: 5000 });
});

test("Dream explains itself while off and saves its settings in Settings @shared", async ({
  page,
}) => {
  await fixtures(page);
  const dream = await serveDream(page, { enabled: false });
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
  const general = settings.getByRole("region", { name: "General", exact: true });
  const imagesGroup = settings.getByRole("region", { name: "Images", exact: true });
  const videosGroup = settings.getByRole("region", { name: "Videos", exact: true });
  const videos = general.getByRole("switch", { name: "Enable Dream Videos", exact: true });
  const videoAmount = videosGroup.getByRole("textbox", { name: "Daily Videos", exact: true });
  await expect(videoAmount).toBeEnabled();
  await videos.click({ force: true });
  await expect(videos).not.toBeChecked();
  await expect(videoAmount).toBeDisabled();
  const images = imagesGroup.getByRole("textbox", { name: "Daily Images", exact: true });
  await images.fill("180");
  await images.press("Enter");
  await expect.poll(() => dream.settings.dailyImages).toBe(180);
  const comparisonSize = settings.getByRole("radiogroup", { name: "Comparison Size", exact: true });
  await expect(comparisonSize.getByRole("radio", { name: "Auto", exact: true })).toBeChecked();
  await comparisonSize.getByText("Two Sides", { exact: true }).click();
  await expect.poll(() => dream.settings.comparisonSize).toBe("two");
  await expect
    .poll(() => dream.requests.map((request) => request.body))
    .toEqual([
      { enabled: true },
      { paused: true },
      { useLoadedProfile: false },
      { videos: false },
      { dailyImages: 180 },
      { comparisonSize: "two" },
    ]);
  await general
    .getByRole("switch", { name: "Enable Dream Images", exact: true })
    .click({ force: true });
  await expect(images).toBeDisabled();
  await expect.poll(() => dream.settings.images).toBe(false);
});

test("Dream displays its daily quota and resets the exhausted kind from its menu @shared", async ({
  page,
}) => {
  await fixtures(page);
  const dream = await serveDream(page);
  Object.assign(dream.settings, { dailyImages: 12, dailyVideos: 4 });
  await page.goto("/dream");
  await page.getByRole("button", { name: "Dream Menu", exact: true }).click();
  const allocation = page.getByRole("menu", { name: "Dream Menu", exact: true });
  await expect(allocation.getByText("Daily Quota", { exact: true })).toBeVisible();
  await expect(
    allocation.getByText("12/12 images · 1/4 videos today", { exact: true }),
  ).toBeVisible();
  await expect(allocation.getByRole("progressbar", { name: "Images Allocation" })).toHaveAttribute(
    "aria-valuenow",
    "100",
  );
  await expect(allocation.getByRole("progressbar", { name: "Videos Allocation" })).toHaveAttribute(
    "aria-valuenow",
    "25",
  );
  const reset = allocation.getByRole("menuitem", { name: "Reset Image Limit", exact: true });
  await reset.click();
  await expect(reset).toBeHidden();
  await expect(allocation.getByRole("progressbar", { name: "Images Allocation" })).toHaveAttribute(
    "aria-valuenow",
    "0",
  );
  await expect(allocation.getByRole("menuitem", { name: "Settings", exact: true })).toBeVisible();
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
    locked: ["enabled"],
  });
  await page.goto("/dream");
  await expect(page.getByText("Dream is off.", { exact: true })).toBeVisible();
  await expect(page.getByText("Set by an administrator.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Turn On", exact: true })).toHaveCount(0);
  await page.goto("/settings#dream");
  const settings = page.getByRole("region", { name: "Settings: Dream", exact: true });
  await expect(settings.getByRole("switch", { name: "Dream", exact: true })).toBeDisabled();
  await expect(
    settings.getByRole("switch", { name: "Run on Loaded Model", exact: true }),
  ).toBeEnabled();
});

test("Dream shows an enforced ceiling after a personal reset @shared", async ({ page }) => {
  await fixtures(page);
  const dream = await serveDream(page);
  dream.settings.dailyImages = 10;
  Object.assign(dream.limits, { hardCeiling: true, dailyImages: 12 });
  dream.usage = { images: 2, videos: 1 };
  dream.admitted = dream.today;
  await page.goto("/dream");
  await page.getByRole("button", { name: "Dream Menu", exact: true }).click();
  const allocation = page.getByRole("menu", { name: "Dream Menu", exact: true });
  await expect(allocation.getByText("Administrator's daily ceiling reached.")).toBeVisible();
  await expect(allocation.getByRole("menuitem", { name: "Reset Image Limit" })).toHaveCount(0);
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
    const sound = (await card.getByRole("button", { name: "Mute", exact: true }).boundingBox())!;
    const cardBox = (await card.boundingBox())!;
    expect(media.y).toBeLessThan(header.y + header.height);
    expect(media.x).toBeGreaterThanOrEqual(header.x + header.width);
    expect(sound.x + sound.width).toBeGreaterThan(cardBox.x + cardBox.width * 0.75);
    expect(sound.y + sound.height).toBeGreaterThan(cardBox.y + cardBox.height * 0.75);
    const bar = (await actions.boundingBox())!;
    expect(bar.y).toBeGreaterThanOrEqual(sound.y + sound.height);
    expect(bar.y + bar.height).toBeLessThanOrEqual(cardBox.y + cardBox.height);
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

test("Settings separates learnt ratings from the person's own Taste rules", async ({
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
  await page.goto("/dream");
  await page.getByRole("button", { name: "Dream Menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Learnt Taste", exact: true }).click();
  await expect(page).toHaveURL(/\/settings#learnt-taste$/);
  const learnt = page.getByRole("region", { name: "Learnt From Your Ratings", exact: true });
  await expect(learnt.getByText("Quiet coastal scenes in soft, misty light.")).toBeVisible();
  await expect(learnt.getByText("40 Recent Signals", { exact: true })).toBeVisible();
  await expect(learnt.getByRole("button", { name: "Portrait 2:3", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Refresh Taste Summary", exact: true }).click();
  await expect(learnt.getByText("Still harbours in soft light.", { exact: true })).toBeVisible();
  const mine = page.getByRole("region", { name: "Your Rules", exact: true });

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
  await section(page, "Settings", "Taste");
  await expect(mine.getByText("Model: Image Quality", { exact: true })).toBeVisible();
  await mine
    .getByRole("button", { name: "Remove Word: foxes in snow from Prefer Less", exact: true })
    .click();
  await expect.poll(() => dream.requests.at(-1)?.body?.preferences.less).toEqual({ words: [] });
  await section(page, "Settings", "Learnt From Your Ratings");
  await learnt.getByRole("button", { name: "crowds", exact: true }).click();
  await page.getByRole("menuitem", { name: "Add to Exclusions", exact: true }).click();
  await expect.poll(() => dream.requests.at(-1)?.body?.preferences.exclusions).toEqual(["crowds"]);
  await section(page, "Settings", "Taste");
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
  await choices
    .locator(".mantine-Modal-header")
    .getByRole("button", { name: "Clear All", exact: true })
    .click();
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

test("Learnt From Your Ratings shows keep rates and marks values from their rows", async ({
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
  await page.goto("/settings#learnt-taste");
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
  await section(page, "Settings", "Taste");
  await expect(
    page
      .getByRole("region", { name: "Your Rules", exact: true })
      .getByText("Tag: golden light", { exact: true }),
  ).toBeVisible();
  // Exclusions are for words and tags; a model can only be a favourite or less of.
  await section(page, "Settings", "Learnt From Your Ratings");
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
    "Projects",
    "Review",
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

test("Dream Set Animate uses the cover or the member shown without a verdict @shared", async ({
  page,
}) => {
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
  await showSide(page, "2");
  const active = page.getByRole("region", { name: "2", exact: true });
  await expect(active).toBeVisible();
  await queue(deckActions, "middle");
  await expect(active).toBeVisible();
  expect(verdicts(dream)).toEqual([]);
});

test("Rate Each advances through a set and Undo steps back one member", async ({
  page,
  isMobile,
}) => {
  await fixtures(page);
  const member = (id: string, index: number) =>
    dreamItem(id, { resultSet: { id: "night-out", index, title: "Night Out", source: "dream" } });
  const dream = await serveDream(page, {
    unseen: [member("cover", 0), member("middle", 1), member("last", 2)],
  });
  await page.goto("/dream");
  const set = page.getByRole("group", { name: "Night Out", exact: true });
  const actions = page.getByRole("group", { name: "Dream Actions", exact: true });
  const mode = set.getByRole("switch", { name: "Rate Each", exact: true });
  const thumb = (name: string) => set.getByRole("tab", { name, exact: true });
  const rate = async (side: string, key: string, dx: number, dy = 0) => {
    if (isMobile) await drag(page, set.getByRole("region", { name: side, exact: true }), dx, dy);
    else await page.keyboard.press(key);
  };
  await mode.check();
  await expect(thumb("1")).toHaveAttribute("aria-selected", "true");
  if (!isMobile) await thumb("1").focus();
  await rate("1", "ArrowLeft", -145);
  await expect(thumb("1, Passed")).toBeVisible();
  await expect(thumb("2")).toHaveAttribute("aria-selected", "true");
  expect(verdicts(dream)).toEqual([]);
  await actions.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(thumb("1")).toHaveAttribute("aria-selected", "true");

  await rate("1", "ArrowRight", 145);
  await expect(thumb("1, Accepted")).toBeVisible();
  await rate("2", "ArrowUp", 0, -170);
  await expect(thumb("2, Liked")).toBeVisible();
  await expect(thumb("3")).toHaveAttribute("aria-selected", "true");
  await actions.getByRole("button", { name: "Pass", exact: true }).click();
  await expect.poll(() => verdicts(dream)).toEqual(["POST /api/dream/sets/night-out/answer"]);
  expect(dream.requests.at(-1)?.body).toEqual({
    ids: ["cover", "middle", "last"],
    verdict: "keep",
    overrides: { middle: "like", last: "discard" },
  });

  await actions.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(thumb("1, Accepted")).toBeVisible();
  await expect(thumb("2, Liked")).toBeVisible();
  await expect(thumb("3")).toHaveAttribute("aria-selected", "true");
  await mode.uncheck();
  await expect(actions.getByRole("button", { name: "Accept All", exact: true })).toBeVisible();
});

test("Rate Each combines comparison votes and likes in one request @shared", async ({ page }) => {
  await fixtures(page);
  const dream = await serveDream(page, {
    unseen: comparison("light", "Which light?", dreamItem("early"), dreamItem("late")),
  });
  await page.goto("/dream");
  await page.getByRole("switch", { name: "Rate Each", exact: true }).check();
  const actions = page.getByRole("group", { name: "Dream Actions", exact: true });
  await actions.getByRole("button", { name: "Like", exact: true }).click();
  await expect(page.getByRole("tab", { name: "Side A, Liked", exact: true })).toBeVisible();
  await actions.getByRole("button", { name: "Accept", exact: true }).click();
  await expect.poll(() => verdicts(dream)).toEqual(["POST /api/dream/pairs/light/answer"]);
  expect(dream.requests.at(-1)?.body).toEqual({ answer: "ab", likedSides: ["a"] });
});

test("A Dream Set member liked on its own stays liked when the rest are passed @shared", async ({
  page,
}) => {
  await fixtures(page);
  const member = (id: string, index: number) =>
    dreamItem(id, {
      resultSet: { id: "night-out", index, title: "Night Out", source: "dream" },
    });
  const dream = await serveDream(page, {
    unseen: [member("cover", 0), member("middle", 1), member("last", 2)],
  });
  await page.goto("/dream");
  const set = page.getByRole("group", { name: "Night Out", exact: true });
  const actions = page.getByRole("group", { name: "Dream Actions", exact: true });
  const like = set.getByRole("button", { name: "Like 2", exact: true });
  await like.click();
  await expect(like).toHaveAttribute("aria-pressed", "true");
  await expect(actions.getByRole("button", { name: "Pass Rest", exact: true })).toBeVisible();
  // Undo takes the side's Like back before any verdict.
  await actions.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(like).toHaveAttribute("aria-pressed", "false");
  await expect(actions.getByRole("button", { name: "Pass All", exact: true })).toBeVisible();
  await like.click();
  await actions.getByRole("button", { name: "Pass Rest", exact: true }).click();
  await expect
    .poll(() => dream.requests.at(-1)?.body)
    .toEqual({
      ids: ["cover", "middle", "last"],
      verdict: "discard",
      overrides: { middle: "like" },
    });
});

test("Picking a Dream Set member likes it and passes the rest, and Undo brings the pick back", async ({
  page,
}) => {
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
  const actions = page.getByRole("group", { name: "Dream Actions", exact: true });
  // With nothing picked, Accept keeps the set and Like rates the member shown.
  await expect(actions.getByRole("button", { name: "Pass All", exact: true })).toBeVisible();
  await expect(actions.getByRole("button", { name: "Accept All", exact: true })).toBeVisible();
  await expect(actions.getByRole("button", { name: "Like 1", exact: true })).toBeVisible();
  await showSide(page, "2");
  await set.getByRole("button", { name: "Pick 2", exact: true }).click();
  await expect(actions.getByRole("button", { name: "Accept 2", exact: true })).toBeVisible();
  await actions.getByRole("button", { name: "Like 2", exact: true }).click();
  await expect(
    page.getByRole("img", { name: "Dream prompt standalone", exact: true }),
  ).toBeVisible();
  await expect
    .poll(() => dream.requests.at(-1)?.body)
    .toEqual({
      ids: ["cover", "middle", "last"],
      verdict: "like",
      likedId: "middle",
      overrides: { cover: "discard", last: "discard" },
    });
  expect(dream.known.get("middle")?.rating).toBe("liked");
  expect(dream.known.get("cover")?.rating).toBe("disliked");
  expect(dream.known.get("last")?.rating).toBe("disliked");
  await actions.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(set.getByRole("button", { name: "Pick 2", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(actions.getByRole("button", { name: "Like 2", exact: true })).toBeVisible();
  await expect
    .poll(() => dream.requests.at(-1)?.body)
    .toEqual({
      ids: ["cover", "middle", "last"],
      setId: "night-out",
    });
  await expect.poll(() => dream.known.get("middle")?.rating).toBeUndefined();
  await expect.poll(() => dream.known.get("last")?.rating).toBeUndefined();
});

test("A Dream comparison asks its question and answers with swipes, keys, picks and buttons", async ({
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
  const caption = page.getByRole("group", { name: "Result Caption", exact: true });
  await expect(caption.getByText("Which Steps?", { exact: true })).toBeVisible();
  await expect(pair).toContainText("A · 20 Steps");
  const actions = page.getByRole("group", { name: "Dream Actions" });
  await expectActions(actions, [
    "Undo",
    "Report",
    "Pass Both",
    "Like A",
    "Accept Both",
    "Animate",
    "AI",
  ]);

  // A drag left passes both, and A accepts both.
  const { width } = (await pair.boundingBox())!;
  await drag(page, pair.getByRole("region", { name: "A · 20 Steps", exact: true }), -width * 0.45);
  await expect.poll(() => dream.requests.length).toBe(1);
  await page.keyboard.press("a");
  await expect.poll(() => dream.requests.length).toBe(2);
  const third = page.getByRole("group", { name: "Which Steps?", exact: true });
  await expect(third).toContainText("A · Guidance 3");
  // A pick narrows Accept to that side; Undo puts the pair back with its pick.
  await third.getByRole("button", { name: "Pick A · Guidance 3", exact: true }).click();
  await actions.getByRole("button", { name: "Accept A", exact: true }).click();
  await expect(page.getByText("Nothing new yet.", { exact: true })).toBeVisible();
  // Undo remains available when the deck is empty.
  const undo = actions.getByRole("button", { name: "Undo", exact: true });
  await expect(undo).toBeEnabled();
  await undo.click();
  await expect(actions.getByRole("button", { name: "Accept A", exact: true })).toBeVisible();
  await page.keyboard.press("1");
  await actions.getByRole("button", { name: "Accept Both", exact: true }).click();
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

test("A three-way comparison fits a small phone and keeps or likes the picked sides", async ({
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
  const actions = page.getByRole("group", { name: "Dream Actions" });
  for (const name of ["Undo", "Pass All", "Like A", "Accept All", "AI"])
    await expect(actions.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 });
  // The verdicts keep one row.
  await expect
    .poll(() =>
      actions
        .locator("[aria-label='Pass All'], [aria-label='Like A'], [aria-label='Accept All']")
        .evaluateAll((buttons) => {
          const centers = buttons.map((button) => {
            const { top, height } = button.getBoundingClientRect();
            return top + height / 2;
          });
          return Math.max(...centers) - Math.min(...centers);
        }),
    )
    .toBeLessThan(2);
  await drag(page, card.getByRole("region", { name: "A · Plain", exact: true }), 140);
  await expect.poll(() => dream.requests[0]?.body).toEqual({ answer: "both" });
  await actions.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(card).toBeVisible();
  await expect.poll(() => dream.requests[1]?.body).toEqual({ ids: ["side-0", "side-1", "side-2"] });

  // The shown thumbnail picks its side on a second tap.
  const sideC = card.getByRole("tab", { name: "Side C", exact: true });
  await expect(sideC).toBeInViewport();
  expect((await sideC.boundingBox())!.height).toBeGreaterThanOrEqual(56);
  await sideC.click();
  await expect(
    page.getByRole("group", { name: "Result Header" }).getByText(/^Bold · /),
  ).toBeVisible();
  await sideC.click();
  await page.keyboard.press("2");
  await actions.getByRole("button", { name: "Accept B & C", exact: true }).click();
  await expect.poll(() => dream.requests[2]?.body).toEqual({ answer: "bc" });
  await actions.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(actions.getByRole("button", { name: "Accept B & C", exact: true })).toBeVisible();
  await expect.poll(() => dream.requests[3]?.body).toEqual({ ids: ["side-0", "side-1", "side-2"] });
  await card.getByRole("button", { name: "Select All", exact: true }).click();
  await card.getByRole("button", { name: "Select None", exact: true }).click();
  await expect(actions.getByRole("button", { name: "Accept All", exact: true })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+a");
  await actions.getByRole("button", { name: "Like All", exact: true }).click();
  await expect.poll(() => dream.requests[4]?.body).toEqual({ answer: "abc", like: true });
  expect([0, 1, 2].map((side) => dream.known.get(`side-${side}`)?.rating)).toEqual([
    "liked",
    "liked",
    "liked",
  ]);
});

test("Comparison suggestions use the side shown @shared", async ({ page }) => {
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
  await expect(page.getByRole("group", { name: "Which Image?", exact: true })).toBeVisible();
  await page.keyboard.press("ArrowRight");
  const actions = page.getByRole("group", { name: "Dream Actions" });
  await expect(actions.getByRole("button", { name: "Like B", exact: true })).toBeVisible();
  const request = page.waitForRequest(
    (req) => req.url().endsWith("/api/suggestions") && req.method() === "POST",
  );
  await page
    .getByRole("group", { name: "Dream Actions" })
    .getByRole("button", { name: "AI", exact: true })
    .click();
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

test("Discards keep the first page when loading more fails @shared", async ({ page }) => {
  await fixtures(page);
  await serveDream(page);
  await page.route("**/api/dream/discarded?*", (route) => {
    const next = Boolean(new URL(route.request().url()).searchParams.get("cursor"));
    return route.fulfill({
      json: {
        items: [dreamItem(next ? "second" : "first")],
        nextCursor: next ? "" : "next",
        total: 2,
      },
    });
  });
  await page.route(
    "**/api/dream/discarded?*cursor=next",
    (route) => route.fulfill({ status: 500, json: { error: "Page unavailable." } }),
    { times: 1 },
  );
  await page.goto("/dream");
  await showView(page, "Discards");
  const first = page.getByRole("button", { name: "View Dream prompt first", exact: true });
  await expect(first).toBeVisible();
  await page.getByRole("button", { name: "Load More", exact: true }).click();
  const retry = page.getByRole("button", { name: "Retry Loading", exact: true });
  await expect(retry).toBeVisible();
  await expect(first).toBeVisible();
  await retry.click();
  await expect(
    page.getByRole("button", { name: "View Dream prompt second", exact: true }),
  ).toBeVisible();
  await expect(first).toBeVisible();
});

test("Dream records the shown card and set members once @shared", async ({ page }) => {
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
  // Desktop shows the set's members side by side, so each is seen.
  await expect.poll(() => [...viewed].sort()).toEqual(["cover", "last", "lead", "middle"]);
  // One member at a time shows nothing new.
  await page.keyboard.press("z");
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("img", { name: "Dream prompt middle", exact: true })).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByRole("img", { name: "Dream prompt cover", exact: true })).toBeVisible();
  expect(viewed).toHaveLength(4);
});

test("A recreated Dream image shows its liked original from its thumbnails", async ({ page }) => {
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
  const versions = page.getByRole("tablist", { name: "Image Versions", exact: true });
  const currentImage = page.getByRole("img", { name: "Recreated clockmaker", exact: true });
  await expect(currentImage).toBeInViewport();
  await expect(versions).toBeHidden();
  releaseSource();
  await expect(versions.getByRole("tab", { name: "Current", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(state.gallery[0].viewed).toBeUndefined();
  await versions.getByRole("tab", { name: "Original", exact: true }).click();
  await expect(
    page.getByRole("img", { name: "Original clockmaker", exact: true }),
  ).toBeInViewport();
  await expect.poll(() => state.gallery[0].viewed).toBe(true);
  expect(verdicts(dream)).toEqual([]);
  await versions.getByRole("tab", { name: "Current", exact: true }).click();
  await expect(currentImage).toBeInViewport();
  await page
    .getByRole("group", { name: "Dream Actions" })
    .getByRole("button", { name: "Accept", exact: true })
    .click();
  await expect.poll(() => verdicts(dream)).toEqual(["POST /api/dream/recreated/keep"]);
});

test("Dream keeps its rating bar and returns to the deck from Media Alone", async ({
  page,
  isMobile,
}) => {
  await fixtures(page);
  const dream = await serveDream(page, { unseen: [dreamItem("one"), dreamItem("two")] });
  await page.goto("/dream");
  const picture = current(page).getByRole("img", { name: "Dream prompt one", exact: true });
  const caption = page.getByRole("group", { name: "Result Caption", exact: true });
  const actions = page.getByRole("group", { name: "Dream Actions", exact: true });
  const enter = page.getByRole("button", { name: "Media Alone", exact: true });
  const back = page.getByRole("button", { name: "Back to Deck", exact: true });
  const height = (await current(page).boundingBox())!.height;
  await (isMobile ? picture.tap() : picture.click());
  await expect(back).toBeVisible();
  await expect(caption).toBeHidden();
  await expect(actions).toBeVisible();
  await expect
    .poll(async () => (await current(page).boundingBox())!.height)
    .toBeGreaterThan(height);
  await page.keyboard.press("c");
  await expect(caption).toBeVisible();
  await page.keyboard.press("c");
  await expect(back).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(caption).toBeVisible();

  await enter.click();
  await back.click();
  await expect(caption).toBeVisible();
  await enter.click();
  await drag(page, picture, 0, -height * 0.4);
  const details = isMobile
    ? page.getByRole("button", { name: "Close Details", exact: true })
    : page.getByRole("complementary", { name: "Generation Details", exact: true });
  await expect(details).toBeVisible();
  if (isMobile) await details.click();
  else await page.keyboard.press("Escape");
  await expect(back).toBeVisible();
  await expect(caption).toBeHidden();
  await drag(page, picture, 0, height * 0.3);
  await expect(caption).toBeVisible();
  expect(verdicts(dream)).toEqual([]);

  await enter.click();
  await actions.getByRole("button", { name: "Like", exact: true }).click();
  await expect.poll(() => verdicts(dream)).toEqual(["POST /api/dream/one/super-like"]);
  await expect(back).toBeVisible();
  await actions.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(picture).toBeVisible();
  await expect
    .poll(() => verdicts(dream))
    .toEqual(["POST /api/dream/one/super-like", "POST /api/dream/undo"]);
});

test("Swipes on Dream's media pass, accept and like, and a pull down opens Details", async ({
  page,
  isMobile,
}) => {
  await fixtures(page);
  const dream = await serveDream(page, {
    unseen: ["one", "two", "three", "four"].map((id) => dreamItem(id)),
  });
  await page.goto("/dream");
  const picture = (id: string) =>
    current(page).getByRole("img", { name: `Dream prompt ${id}`, exact: true });
  await expect(picture("one")).toBeVisible();
  const { width, height } = (await current(page).boundingBox())!;
  await drag(page, picture("one"), 0, -height * 0.4);
  await expect(picture("two")).toBeVisible();
  await drag(page, picture("two"), width * 0.45);
  await expect(picture("three")).toBeVisible();
  // A short drag springs back.
  await drag(page, picture("three"), -30);
  await expect(picture("three")).toBeVisible();
  await drag(page, picture("three"), -width * 0.45);
  await expect(picture("four")).toBeVisible();
  await drag(page, picture("four"), 0, height * 0.3);
  await expect(
    isMobile
      ? page.getByRole("button", { name: "Close Details", exact: true })
      : page.getByRole("complementary", { name: "Generation Details", exact: true }),
  ).toBeVisible();
  await expect
    .poll(() => verdicts(dream))
    .toEqual([
      "POST /api/dream/one/super-like",
      "POST /api/dream/two/keep",
      "POST /api/dream/pass",
    ]);
});

test("Desktop shows a comparison side by side, where a click picks and Z shows one side @shared", async ({
  page,
}) => {
  await fixtures(page);
  const dream = await serveDream(page, {
    unseen: comparison("light", "Which Light?", dreamItem("warm"), dreamItem("cool")),
  });
  await page.goto("/dream");
  const card = page.getByRole("group", { name: "Which Light?", exact: true });
  const earlier = card.getByRole("region", { name: "A · Earlier", exact: true });
  const later = card.getByRole("region", { name: "B · Later", exact: true });
  await expect(earlier).toBeVisible();
  await expect(later).toBeVisible();
  const actions = page.getByRole("group", { name: "Dream Actions", exact: true });
  await expect(card.getByText(/to pick/)).toBeVisible();
  await later.click();
  await expect(card.getByRole("button", { name: "Pick B · Later", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(actions.getByRole("button", { name: "Accept B", exact: true })).toBeVisible();
  await expect(actions.getByRole("button", { name: "Like B", exact: true })).toBeVisible();
  // A two-way comparison keeps one pick: picking the other side moves it.
  await page.keyboard.press("1");
  await expect(actions.getByRole("button", { name: "Accept A", exact: true })).toBeVisible();
  await page.keyboard.press("z");
  await expect(later).toBeHidden();
  await expect(card.getByRole("tab", { name: "Side A, Picked", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(later).toBeVisible();
  await page.getByRole("button", { name: "Shortcuts", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Shortcuts" })).toContainText("Media Alone");
  await page.keyboard.press("Escape");
  await page.keyboard.press("f");
  await expect.poll(() => dream.requests.at(-1)?.body).toEqual({ answer: "a", like: true });
});

test("Dream titles results as the Gallery does and captions them with their reason @shared", async ({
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
  const header = page.getByRole("group", { name: "Result Header", exact: true });
  await expect(header.getByText("Laugh at the Mirror", { exact: true })).toBeVisible();
  const caption = page.getByRole("group", { name: "Result Caption", exact: true });
  await expect(caption.getByText("Mirror Study", { exact: true })).toBeVisible();
  await expect(caption).toContainText("Arcing handheld camera to the mirror.");
  await expect(header).not.toContainText("Mirror Study");
  const details = await previewDetails(page.locator("body"), false);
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

test("Dream keeps its card, caption and verdicts in place across sides, picks and cards", async ({
  page,
  isMobile,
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
  const card = page.locator('[aria-roledescription="card"][data-depth="0"]');
  const caption = page.getByRole("group", { name: "Result Caption", exact: true });
  const actions = page.getByRole("group", { name: "Dream Actions", exact: true });
  await expect(page.getByRole("group", { name: "Which Steps?", exact: true })).toBeVisible();
  const first = { card: await box(card), caption: await box(caption), actions: await box(actions) };

  // A pick and the other side with its long title move nothing.
  await page.keyboard.press("1");
  await expect(actions.getByRole("button", { name: "Accept A", exact: true })).toBeVisible();
  if (isMobile) await card.getByRole("tab", { name: "Side B", exact: true }).click();
  else await page.keyboard.press("ArrowRight");
  await expect(
    page
      .getByRole("group", { name: "Result Header", exact: true })
      .getByText(/40 Steps, a variant/),
  ).toBeVisible();
  await expectSame(caption, first.caption);
  await expectSame(actions, first.actions);

  // Changing the card and strip keeps the outer card and verdict bar in place.
  await page.keyboard.press("a");
  await expect(page.getByRole("group", { name: "Which Guidance?", exact: true })).toBeVisible();
  await expectSame(card, first.card);
  await expectSame(actions, first.actions);
  await page.keyboard.press("a");
  await expect(current(page)).toBeVisible();
  await expectSame(card, first.card);
  await expectSame(actions, first.actions);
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
  await page.keyboard.press("a");
  await expect(
    page.getByRole("button", { name: "Dream View", exact: true }),
  ).toHaveAccessibleDescription("3 images and 0 videos waiting");
});

test("The Dream header closes to the previous gallery and offers direct gallery navigation", async ({
  page,
}) => {
  await fixtures(page);
  await serveDream(page, { unseen: [dreamItem("one")] });
  await page.goto("/videos");
  await page.getByRole("link", { name: "Dream", exact: true }).click();
  await expect(page.getByRole("navigation", { name: "Creative Modes" })).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Result Header", exact: true })).toBeVisible();
  await showView(page, "History");
  await page.getByRole("button", { name: "Close Dream", exact: true }).click();
  await expect(page).toHaveURL(/\/videos$/);

  await page.goto("/dream");
  await page.getByRole("button", { name: "Close Dream", exact: true }).click();
  await expect(page).toHaveURL(/\/images$/);
  await page.getByRole("link", { name: "Dream", exact: true }).click();
  await page.getByRole("button", { name: "Dream Menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Videos", exact: true }).click();
  await expect(page).toHaveURL(/\/videos$/);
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
  await actions.getByRole("button", { name: "Like", exact: true }).click();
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
      "Create a project to steer Dream with a brief, a pinned person and generation limits.",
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
      proposal("mara", "rule", "Mara", { rule: "red hair" }),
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

test("Dream autoplays silently when sound is blocked and plays sound from the side shown", async ({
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
  const { dataUrl } = readVideoClip(testInfo.project.use.browserName);
  const video = (id: string) =>
    dreamItem(id, {
      type: "video",
      url: `${dataUrl}#${id}`,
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

  if (testInfo.project.use.isMobile)
    await pair.getByRole("tab", { name: "Side B", exact: true }).click();
  else await page.keyboard.press("ArrowRight");
  await expect(playerA).toHaveJSProperty("muted", true);
  await expect(playerB).toHaveJSProperty("muted", false);
  await pair.getByRole("button", { name: "Mute", exact: true }).click();
  await expect(playerB).toHaveJSProperty("muted", true);
});

for (const surface of ["Gallery", "Gallery Review"] as const) {
  test(`${surface} retries a video when the media connection returns`, async ({
    page,
  }, testInfo) => {
    const state = await fixtures(page);
    const { format, mimeType, buffer } = readVideoClip(testInfo.project.use.browserName);
    const url = `/test-media/review-retry.${format}`;
    state.gallery.push({
      ...dreamItem("review-retry", { type: "video", url, width: 32, height: 18 }),
      dream: undefined,
    });
    let available = false;
    await page.route(`**${url}`, (route) => {
      if (!available) return route.abort("failed");
      const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? "");
      if (!range) return route.fulfill({ contentType: mimeType, body: buffer });
      const start = Number(range[1]);
      const end = Math.min(Number(range[2] || buffer.length - 1), buffer.length - 1);
      return route.fulfill({
        status: 206,
        contentType: mimeType,
        headers: {
          "content-range": `bytes ${start}-${end}/${buffer.length}`,
          "accept-ranges": "bytes",
        },
        body: buffer.subarray(start, end + 1),
      });
    });
    const review = surface === "Gallery Review";
    await page.goto(review ? "/videos/review" : "/videos/review-retry");
    const card = review
      ? page.getByRole("group", { name: "Current Gallery Video" })
      : page.getByRole("dialog", { name: "Generation", exact: true });
    const controls = card.getByRole("group", { name: "Video Controls", exact: true });
    const retry = review
      ? controls.getByRole("button", { name: "Play", exact: true })
      : card.getByRole("button", { name: "Retry", exact: true });
    await expect(retry).toBeVisible();
    available = true;
    await retry.click();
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
  const { dataUrl } = readVideoClip(testInfo.project.use.browserName);
  const item = dreamItem("updated-video-metadata", {
    type: "video",
    url: dataUrl,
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

test("Dream keeps Images and Videos separate through the view, history and discards", async ({
  page,
  isMobile,
}, testInfo) => {
  await fixtures(page);
  const { dataUrl } = readVideoClip(testInfo.project.use.browserName);
  const video = (id: string) =>
    dreamItem(id, {
      type: "video",
      url: `${dataUrl}#${id}`,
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
  const player = pair.locator("video").first();
  await expect(pair.locator("video")).toHaveCount(2);
  await expect(player).toHaveAttribute("aria-label", "Dream prompt video-a");
  await expect(player).toHaveAttribute("src", /#video-a$/);
  await expect(player).toHaveJSProperty("videoWidth", 32);
  await expect(player).toHaveJSProperty("paused", false);
  const view = page.locator("body");
  const details = await previewDetails(view, isMobile);
  await expect(details).toContainText("Dream prompt video-a");
  await expect(details).toContainText("Video Profile A");
  await closeDetails(view, details, isMobile);
  if (isMobile) await pair.getByRole("tab", { name: "Side B", exact: true }).click();
  else await page.keyboard.press("ArrowRight");
  const nextDetails = await previewDetails(view, isMobile);
  await expect(nextDetails).toContainText("Dream prompt video-b");
  await expect(nextDetails).toContainText("Video Profile B");
  await expect(nextDetails).not.toContainText("Dream prompt video-a");
  await closeDetails(view, nextDetails, isMobile);
  expect(dream.requests).toEqual([]);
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
  await page.keyboard.press("2");
  await page.getByRole("button", { name: "Accept B", exact: true }).click();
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
  await page.keyboard.press("1");
  await page.getByRole("button", { name: "Accept A", exact: true }).click();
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
  await page.getByRole("button", { name: "Accept A", exact: true }).click();
  await expect(
    current(page).getByRole("img", { name: "Dream prompt latest", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(page.getByRole("group", { name: "Which arrived?", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Accept Both", exact: true }).click();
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

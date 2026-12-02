import { type Page, expect, test } from "@playwright/test";

import {
  backToActionMenu,
  closeTextEditor,
  expandAssistantMenu,
  expandComposer,
  finishTyping,
  fixtures,
  image,
  promptMenu,
  stamp,
  viewerAction,
  viewerChangeButton,
  viewerChangeMenu,
} from "./fixtures";

const ideas = [
  { label: "Blue-Hour Lighthouse", prompt: "A lighthouse in rolling fog at blue hour" },
  {
    label: "Lantern Market",
    brief: "Paper lanterns reflected in wet stalls",
    prompt: "A harbour market under paper lanterns",
  },
  { label: "Sleeping Fishing Boats", prompt: "Fishing boats asleep on a glassy bay" },
  { label: "Quiet Coast", prompt: "Clouds above a quiet coast" },
  { label: "Rocky Beach Sunrise", prompt: "Dawn on a rocky beach" },
  { label: "Boats Under Stars", prompt: "Boats under stars" },
];
const steps = [
  {
    label: "Warmer Light",
    brief: "Golden light catches the wing edges",
    request: "make the light warmer",
    prompt: "An amber bird, warm light",
  },
  { label: "Closer Crop", request: "crop closer", prompt: "A close crop of an amber bird" },
  { label: "Night Version", request: "set it at night", prompt: "An amber bird at night" },
  { label: "Rain", request: "add rain", prompt: "A bird in rain" },
  { label: "Fog", request: "add fog", prompt: "A bird in fog" },
  { label: "Amber Sky", request: "add an amber sky", prompt: "A bird under an amber sky" },
];

async function serveTemplates(page: Page) {
  await page.route("**/api/assistant/change-templates/softer?*", (route) =>
    route.fulfill({ json: { instruction: "soften the shadows" } }),
  );
  await page.route("**/api/assistant", (route) =>
    route.fulfill({
      json: {
        available: true,
        presets: [],
        themes: [],
        changes: [
          {
            id: "softer",
            label: "Softer Shadows",
            description: "Gentler contrast.",
            group: "Lighting & Weather",
          },
        ],
      },
    }),
  );
}

/** Answers `/api/suggestions` like Studio does for an account with a taste profile. */
async function suggest(page: Page) {
  const asked: any[] = [];
  await page.route("**/api/suggestions", (route) => {
    const body = route.request().postDataJSON();
    asked.push(body);
    return route.fulfill({
      json: {
        suggestions:
          body.surface === "composer"
            ? ideas
            : body.request
              ? [{ ...steps[0], action: "recreate", summary: "Warmed the light on the bird." }]
              : steps,
      },
    });
  });
  return asked;
}
async function openViewer(page: Page) {
  const state = await fixtures(page);
  const settings = { profileId: "image:test", seed: 1234567, steps: 28, count: 2 };
  const item = {
    id: "hub",
    jobId: "job-hub",
    sessionId: "session-hub",
    type: "image",
    status: "done",
    url: image,
    thumbnailUrl: image,
    prompt: "An amber bird",
    width: 1024,
    height: 1024,
    createdAt: stamp,
    settings,
  };
  state.jobs.push({
    id: "job-hub",
    jobId: "job-hub",
    sessionId: "session-hub",
    status: "completed",
    operation: "image",
    input: { kind: "image", prompt: item.prompt, ...settings },
    items: [item],
    outputs: [item],
    createdAt: stamp,
    updatedAt: stamp,
  });
  state.gallery.push(item);
  return state;
}

test("The composer groups ideas and draft suggestions in its compact and expanded AI menus", async ({
  page,
}) => {
  const state = await fixtures(page);
  const asked = await suggest(page);
  await page.route("**/api/prompts?kind=positive", (route) =>
    route.fulfill({
      json: { prompts: [{ text: ideas[1].prompt, at: stamp, uses: 1 }], enabled: true },
    }),
  );
  await page.goto("/images");
  const first = { surface: "composer", kind: "image", profileId: "image:test", fresh: false };
  const fresh = { ...first, fresh: true };
  // An empty prompt's ideas are fetched once the page is idle, before any menu opens.
  await expect.poll(() => asked).toEqual([first]);
  const dock = page.locator("[data-composer-dock]");
  const compactMenu = await promptMenu(dock, "Prompt");
  // An empty prompt has nothing to rewrite: its ideas sit in the menu itself, with no Templates.
  await expect(compactMenu.getByRole("menuitem", { name: "Templates", exact: true })).toHaveCount(
    0,
  );
  await expect(
    compactMenu.getByRole("menuitem", { name: ideas[0].label, exact: true }),
  ).toBeVisible();
  const lantern = compactMenu.getByRole("menuitem", { name: ideas[1].label, exact: true });
  await expect(lantern).toHaveAccessibleDescription(ideas[1].brief!);
  await expect(lantern.getByText(ideas[1].brief!, { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(compactMenu).toBeHidden();
  await expandComposer(page);
  const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
  await expect(
    page
      .getByRole("group", { name: "Generation Inputs", exact: true })
      .getByRole("combobox", { name: "Suggestions", exact: true }),
  ).toHaveCount(0);
  await prompt.click();
  let menu = await promptMenu(page, "Prompt");
  const sorted = ideas.map((idea) => idea.label).sort((a, b) => a.localeCompare(b));
  await expect(menu.getByRole("menuitem").first()).toHaveText(sorted[0]);
  for (const idea of sorted)
    await expect(menu.getByRole("menuitem", { name: idea, exact: true })).toBeVisible();
  // The prewarmed answer serves both menus without asking again.
  expect(asked).toEqual([first]);
  await menu.getByRole("menuitem", { name: "Refresh", exact: true }).click();
  await expect.poll(() => asked).toEqual([first, fresh]);
  await menu.getByRole("menuitem", { name: ideas[1].label, exact: true }).click();
  await expect(prompt).toHaveValue(ideas[1].prompt);
  // Picking an idea fetches the next set in the background.
  await expect.poll(() => asked).toEqual([first, fresh, fresh]);
  await finishTyping(page);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(prompt).toHaveValue("");
  await prompt.fill("A fox");
  menu = await promptMenu(page, "Prompt");
  await expandAssistantMenu(menu, "Suggestions");
  const suggestions = menu.getByRole("group", { name: "Suggestions", exact: true });
  await expect(
    suggestions.getByRole("menuitem", { name: steps[0].label, exact: true }),
  ).toHaveAccessibleDescription(steps[0].brief!);
  expect(asked.at(-1)).toEqual({
    surface: "draft",
    kind: "image",
    profileId: "image:test",
    prompt: "A fox",
    fresh: false,
  });
  await suggestions.getByRole("menuitem", { name: steps[0].label, exact: true }).click();
  await expect(prompt).toHaveValue(steps[0].prompt);
  await expect(page.getByLabel("Proposed Action", { exact: true })).toHaveText("Generate");
  // The writer's summary says what changed, in place of the changed words.
  await expect(page.getByText("Warmed the light on the bird.", { exact: true })).toBeVisible();
  expect(state.jobs).toHaveLength(0);
  await finishTyping(page);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(prompt).toHaveValue("A fox");

  await prompt.fill("");
  menu = await promptMenu(page, "Prompt");
  await menu.getByRole("menuitem", { name: ideas[1].label, exact: true }).click();
  await expect(page.getByText(ideas[1].label, { exact: true })).toBeVisible();
  await finishTyping(page);
  await page.getByRole("button", { name: "Recent", exact: true }).click();
  const recent = page.getByRole("dialog", { name: "Recent", exact: true });
  await recent.getByRole("option", { name: `Use Prompt: ${ideas[1].prompt}`, exact: true }).click();
  await expect(prompt).toHaveValue(ideas[1].prompt);
  await expect(page.getByText(ideas[1].label, { exact: true })).toBeHidden();
});

test("The viewer groups Suggestions and Templates with their briefs", async ({
  page,
}, testInfo) => {
  await openViewer(page);
  await serveTemplates(page);
  const asked: any[] = [];
  const others = [
    {
      label: "Snowfall",
      brief: "Flakes drift past the bird",
      request: "add snow",
      prompt: "An amber bird in snow",
    },
  ];
  // The first answer and the refreshed one each wait to be released, so loading shows.
  const release: (() => void)[] = [];
  const held = [0, 1].map(() => new Promise<void>((resolve) => release.push(resolve)));
  await page.route("**/api/suggestions", async (route) => {
    const body = route.request().postDataJSON();
    if (body.surface !== "viewer" || body.action !== "edit") return route.fallback();
    if (body.savedOnly) return route.fulfill({ json: { suggestions: [] } });
    asked.push(body);
    await held[body.fresh ? 1 : 0];
    return route.fulfill({
      json: {
        suggestions: body.fresh ? others : steps,
        ...(asked.length === 3 && { notice: "No new suggestions. Previous choices kept." }),
      },
    });
  });
  await page.goto("/images");
  await page.getByRole("button", { name: "Open image: Amber Bird", exact: true }).click();
  const viewer = page.getByRole("dialog", { name: "Generation", exact: true });
  const menu = await viewerChangeMenu(page);
  await expect(menu.getByRole("menuitem", { name: "Edit in Composer", exact: true })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Prompt", exact: true })).toHaveCount(0);
  await expect(menu.getByRole("menuitem", { name: "Review Prompt", exact: true })).toHaveAttribute(
    "aria-checked",
    "false",
  );
  await page.keyboard.press("Escape");
  await expect(viewerChangeButton(page)).toBeFocused();
  await viewerChangeMenu(page);
  const get = menu.getByRole("menuitem", { name: "Get Suggestions", exact: true });
  await expect(get).toBeEnabled();
  await expect(menu.getByRole("menuitem", { name: "Custom…", exact: true })).toBeVisible();
  expect(asked).toEqual([]);
  await get.click();
  await expect(get).toBeDisabled();
  await expandAssistantMenu(menu, "Suggestions");
  await expect(menu.getByRole("menuitem", { name: "Loading…", exact: true })).toBeDisabled();
  const refresh = menu.getByRole("menuitem", { name: "Refresh", exact: true });
  release[0]();
  await expect(
    menu.getByRole("menuitem", { name: steps[0].label, exact: true }),
  ).toHaveAccessibleDescription(steps[0].brief!);
  await backToActionMenu(menu);
  await expect(menu.getByText("Templates", { exact: true })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: / in Composer/ }).first()).toHaveText(
    "Edit in Composer",
  );
  expect(asked).toEqual([
    {
      surface: "viewer",
      action: "edit",
      jobId: "job-hub",
      fresh: false,
      itemId: "hub",
      includeMenus: true,
    },
  ]);
  await refresh.click();
  await expect(refresh).toBeDisabled();
  release[1]();
  await expandAssistantMenu(menu, "Suggestions");
  await expect(menu.getByRole("menuitem", { name: "Snowfall", exact: true })).toBeVisible();
  expect(asked.at(-1)).toEqual({
    surface: "viewer",
    action: "edit",
    jobId: "job-hub",
    fresh: true,
    itemId: "hub",
    includeMenus: true,
  });
  await backToActionMenu(menu);
  await refresh.click();
  await expect(refresh).toHaveAccessibleDescription("No new suggestions. Previous choices kept.");
  await expandAssistantMenu(menu, "Suggestions");
  await expect(menu.getByRole("menuitem", { name: "Snowfall", exact: true })).toBeVisible();
  // Custom… asks for the change in a box of its own, leaving the prompt as it was.
  await backToActionMenu(menu);
  await menu.getByRole("menuitem", { name: "Custom…", exact: true }).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
  const custom = page.getByRole("dialog", { name: "Custom Edit", exact: true });
  const change = custom.getByRole("textbox", { name: "Change", exact: true });
  const send = custom.getByRole("button", { name: "Run", exact: true });
  await expect(send).toBeDisabled();
  const customMenu = await promptMenu(custom.locator('[data-position="right"]'), "Change");
  await expandAssistantMenu(customMenu, "Templates");
  await customMenu.getByRole("menuitem", { name: "Lighting & Weather", exact: true }).click();
  await customMenu.getByRole("menuitem", { name: "Softer Shadows", exact: true }).click();
  await expect(change).toHaveValue("soften the shadows");
  await promptMenu(custom.locator('[data-position="right"]'), "Change");
  await expandAssistantMenu(customMenu, "Suggestions");
  const snowfall = customMenu.getByRole("menuitem", { name: "Snowfall", exact: true });
  await expect(snowfall).toHaveAccessibleDescription(others[0].brief);
  await snowfall.click();
  await expect(change).toHaveValue("add snow");
  await change.fill("make it night");
  await expect(send).toBeEnabled();
  await custom
    .getByRole("button", {
      name: testInfo.project.use.isMobile ? "Close Custom Edit" : "Cancel",
      exact: true,
    })
    .click();
  await expect(custom).toHaveCount(0);
  await closeTextEditor(page, "Prompt");
  await expect(viewer.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    "An amber bird",
  );
  expect(asked.filter((body) => body.surface === "change")).toEqual([]);
  await viewerAction(page, "Discover");
  await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText([
    "More Like This",
    "Similar",
  ]);
});

test("Viewer prompt suggestions use the selected operation and wait for review", async ({
  page,
}) => {
  const state = await openViewer(page);
  state.gallery[0].title = "Original Amber Bird";
  const asked: unknown[] = [];
  const suggestionActions: string[] = [];
  await page.route("**/api/assistant", (route) =>
    route.fulfill({
      json: {
        available: true,
        presets: [],
        themes: [],
        changes: [
          {
            id: "repair",
            label: "Repair Detail",
            actions: ["edit"],
          },
          {
            id: "viewpoint",
            label: "New Viewpoint",
            actions: ["recreate"],
            group: "Reframe",
          },
        ],
      },
    }),
  );
  const instruction = "Warm the light on the bird, keeping everything else unchanged.";
  await page.route("**/api/suggestions", (route) => {
    const body = route.request().postDataJSON();
    if (body.surface !== "viewer" && body.surface !== "change") return route.fallback();
    if (body.surface === "viewer") {
      suggestionActions.push(body.includeMenus ? "prepared" : body.action);
      if (body.includeMenus)
        return route.fulfill({
          json: {
            suggestions: steps,
            resultMenus: { viewer: steps, edit: steps, recreate: steps, animate: [] },
          },
        });
      return route.fulfill({ json: { suggestions: steps } });
    }
    asked.push(body);
    const [action] = body.actions;
    return route.fulfill({
      json: {
        suggestions: [
          { ...steps[0], action, prompt: action === "edit" ? instruction : steps[0].prompt },
        ],
      },
    });
  });
  const openSource = () =>
    page.getByRole("button", { name: "Open image: Original Amber Bird", exact: true }).click();
  await page.goto("/images");
  await openSource();
  const viewer = page.getByRole("dialog", { name: "Generation", exact: true });
  const prompt = viewer.getByRole("textbox", { name: "Prompt", exact: true });
  const reopenSource = async () => {
    await viewer.getByRole("button", { name: "Close Generation", exact: true }).click();
    await expect(viewer).toBeHidden();
    await openSource();
  };
  const openAI = async () => {
    await viewer.getByRole("button", { name: "AI for Prompt", exact: true }).click();
    return page.getByRole("menu").first();
  };
  await expect.poll(() => suggestionActions).toEqual(["prepared"]);
  let menu = await openAI();
  await expect(menu.getByText("Apply As", { exact: true })).toHaveCount(0);
  await expect(menu.getByRole("radio", { name: "Recreate", exact: true })).toBeChecked();
  const review = () => menu.getByRole("menuitem", { name: "Review Prompt", exact: true });
  await expect(menu.getByRole("menuitem").first()).toHaveText("Review Prompt");
  await expect(review()).toHaveAttribute("aria-checked", "true");
  await expandAssistantMenu(menu, "Templates");
  await expect(menu.getByRole("menuitem", { name: "Repair Detail", exact: true })).toHaveCount(0);
  await menu.getByRole("menuitem", { name: "Reframe", exact: true }).click();
  await expect(menu.getByRole("menuitem", { name: "New Viewpoint", exact: true })).toBeVisible();
  await backToActionMenu(menu);
  await backToActionMenu(menu);
  await expandAssistantMenu(menu, "Suggestions");
  await menu.getByRole("menuitem", { name: steps[0].label, exact: true }).click();
  expect(suggestionActions).toEqual(["prepared"]);
  await expect(prompt).toHaveValue(steps[0].prompt);
  expect(asked).toEqual([
    expect.objectContaining({
      actions: ["recreate"],
      prompt: "An amber bird",
      request: steps[0].request,
    }),
  ]);
  expect(state.jobs).toHaveLength(1);
  await viewer.getByRole("button", { name: "Generate", exact: true }).click();
  await expect.poll(() => state.jobs.length).toBe(2);
  expect(state.jobs[1]).toMatchObject({
    operation: "image",
    parentItemId: "hub",
    input: {
      prompt: steps[0].prompt,
      profileId: "image:test",
      referenceAssets: [],
      seed: "",
    },
  });

  await reopenSource();
  menu = await openAI();
  await menu.getByText("Edit", { exact: true }).click();
  await expect(menu.getByRole("radio", { name: "Edit", exact: true })).toBeChecked();
  await expandAssistantMenu(menu, "Templates");
  await expect(menu.getByRole("menuitem", { name: "Repair Detail", exact: true })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Reframe", exact: true })).toHaveCount(0);
  await backToActionMenu(menu);
  await expandAssistantMenu(menu, "Suggestions");
  await menu.getByRole("menuitem", { name: steps[0].label, exact: true }).click();
  expect(suggestionActions).toEqual(["prepared"]);
  await expect(prompt).toHaveValue(instruction);
  await expect(viewer.getByLabel("Proposed Action", { exact: true })).toHaveText("Edit");
  expect(asked.at(-1)).toMatchObject({
    actions: ["edit"],
    profileId: "image:test",
    prompt: "An amber bird",
    request: steps[0].request,
  });
  expect(state.jobs).toHaveLength(2);
  await viewer.getByRole("button", { name: "Run", exact: true }).click();
  await expect.poll(() => state.jobs.length).toBe(3);
  expect(state.referenceRequests).toContainEqual({ galleryItemId: "hub" });
  expect(state.jobs[2]).toMatchObject({
    operation: "refine",
    parentItemId: "hub",
    input: {
      prompt: instruction,
      profileId: "image:test",
      referenceAssets: [{ assetId: "asset-hub", slot: "image" }],
    },
  });

  await reopenSource();
  menu = await openAI();
  await menu.getByText("Recreate", { exact: true }).click();
  await review().click();
  await expect(review()).toHaveAttribute("aria-checked", "false");
  await expandAssistantMenu(menu, "Suggestions");
  await menu.getByRole("menuitem", { name: steps[0].label, exact: true }).click();
  await expect.poll(() => state.jobs.length).toBe(4);
  expect(state.jobs[3]).toMatchObject({
    parentItemId: "hub",
    input: { prompt: steps[0].prompt, seed: "" },
  });
});

test("Custom Animation suggests what could happen from the image, filling the instruction", async ({
  page,
}) => {
  await openViewer(page);
  const asked: any[] = [];
  const motion = [
    { label: "Wings Unfold", request: "The bird spreads its wings and takes off." },
    { label: "Slow Push In", request: "The camera slowly pushes in on the bird." },
  ].map((idea) => ({ ...idea, prompt: idea.request }));
  await page.route("**/api/suggestions", (route) => {
    const body = route.request().postDataJSON();
    if (body.surface !== "animate") return route.fallback();
    asked.push(body);
    return route.fulfill({ json: { suggestions: motion } });
  });
  await page.goto("/images");
  await page.getByRole("button", { name: "Open image: Amber Bird", exact: true }).click();
  await viewerAction(page, "Animate");
  await page.getByRole("menuitem", { name: "Custom…", exact: true }).click();
  await expect(page.getByRole("menu", { name: "Animate", exact: true })).toBeHidden();
  const dialog = page.getByRole("dialog", { name: "Custom Animation", exact: true });
  await dialog
    .locator('[data-position="right"]')
    .getByRole("button", { name: "AI for Instruction", exact: true })
    .click();
  const menu = page.getByRole("menu", { name: "AI for Instruction", exact: true });
  await expandAssistantMenu(menu, "Suggestions");
  await menu.getByRole("menuitem", { name: "Wings Unfold", exact: true }).click();
  expect(asked.length).toBeGreaterThan(0);
  for (const body of asked)
    expect(body).toMatchObject({
      surface: "animate",
      jobId: "job-hub",
      fresh: false,
      itemId: "hub",
    });
  await expect(page.getByRole("textbox", { name: "Instruction", exact: true }).last()).toHaveValue(
    "The bird spreads its wings and takes off.",
  );
});

test("The prompt offers Library's fixed changes with the image's suggestions", async ({ page }) => {
  await openViewer(page);
  await serveTemplates(page);
  const asked: any[] = [];
  await page.route("**/api/suggestions", (route) => {
    const body = route.request().postDataJSON();
    asked.push(body);
    return route.fulfill({
      json: {
        suggestions:
          body.surface === "viewer"
            ? steps
            : [
                {
                  action: "recreate",
                  label: "Softer Shadows",
                  request: "soften the shadows",
                  prompt: "An amber bird with softer shadows",
                },
              ],
      },
    });
  });
  await page.goto("/images");
  await page.getByRole("button", { name: "Open image: Amber Bird", exact: true }).click();
  const menu = await viewerChangeMenu(page, "Recreate");
  await expect(menu.getByText("Templates", { exact: true })).toBeVisible();
  await expect(menu.getByText("Gentler contrast.", { exact: true })).toHaveCount(0);
  await expect(menu.getByRole("menuitem")).toHaveText([
    "Review Prompt",
    "Suggestions",
    "Templates",
    /^Custom…/,
    "Refresh",
    "Run Again",
    "Run Again, Same Seed",
    "Save as Preset…",
    "Compare in Composer",
    "Recreate in Composer",
  ]);
  await expandAssistantMenu(menu, "Templates");
  await menu.getByRole("menuitem", { name: "Lighting & Weather", exact: true }).click();
  const template = menu.getByRole("menuitem", { name: "Softer Shadows", exact: true });
  await expect(template).toHaveAccessibleDescription("Gentler contrast.");
  await template.click();
  await expect
    .poll(() => asked.find((body) => body.surface === "change"))
    .toMatchObject({ templateId: "softer", actions: ["recreate"] });
  expect(asked.find((body) => body.surface === "change")).not.toHaveProperty("request");
});

test("Animate offers motions written for the image, then its templates and Custom…", async ({
  page,
}, testInfo) => {
  if (!testInfo.project.use.isMobile) await page.setViewportSize({ width: 1120, height: 500 });
  const state = await openViewer(page);
  const motion = [
    { label: "Wings Unfold", request: "The bird spreads its wings and takes off." },
    { label: "Slow Push In", request: "The camera moves closer." },
    { label: "Head Turn", request: "The bird turns its head." },
    { label: "Clouds Drift", request: "Clouds pass behind the bird." },
    { label: "Bird Sings", request: "The bird sings." },
    { label: "Feathers Rustle", request: "A breeze ruffles the feathers." },
  ];
  const asked: any[] = [];
  await page.route("**/api/suggestions", (route) => {
    const body = route.request().postDataJSON();
    if (body.surface !== "animate" && !body.includeMenus) return route.fallback();
    asked.push(body);
    const animate = motion.map((m) => ({ ...m, prompt: m.request }));
    return route.fulfill({
      json: body.includeMenus
        ? { suggestions: [], resultMenus: { viewer: [], edit: [], recreate: [], animate } }
        : { suggestions: animate },
    });
  });
  await page.goto("/images");
  await page.getByRole("button", { name: "Open image: Amber Bird", exact: true }).click();
  const viewer = page.getByRole("dialog", { name: "Generation", exact: true });
  await expect(viewer.getByRole("button", { name: "Animate", exact: true })).toBeVisible();
  const warmed = {
    surface: "viewer",
    jobId: "job-hub",
    itemId: "hub",
    savedOnly: true,
    includeMenus: true,
  };
  await expect.poll(() => asked).toEqual([warmed]);
  await viewerAction(page, "Animate");
  const menu = page.getByRole("menu").first();
  await expect(menu.getByRole("menuitem", { name: "Suggestions", exact: true })).toBeEnabled();
  await expect(menu.getByRole("menuitem", { name: "Templates", exact: true })).toBeEnabled();
  await expect(menu.getByRole("menuitem", { name: "Custom…", exact: true })).toBeVisible();
  const refresh = menu.getByRole("menuitem", { name: "Refresh", exact: true });
  await refresh.scrollIntoViewIfNeeded();
  await expect(refresh).toBeInViewport();
  await expandAssistantMenu(menu, "Templates");
  const templateRows = menu.getByRole("group", { name: "Templates", exact: true });
  await expect(templateRows.getByRole("menuitem")).toHaveText([
    "Subject Movement",
    "Cinematic Camera",
  ]);
  await menu.getByRole("menuitem", { name: "Subject Movement", exact: true }).click();
  const movementRows = menu.getByRole("group", { name: "Subject Movement", exact: true });
  await expect(movementRows.getByRole("menuitem")).toHaveText(["Action", "Living Photo"]);
  await backToActionMenu(menu);
  await expandAssistantMenu(menu, "Suggestions");
  const ideaRows = menu.getByRole("group", { name: "Suggestions", exact: true });
  await expect(ideaRows.getByRole("menuitem")).toHaveText(motion.map((idea) => idea.label).sort());
  expect(asked).toEqual([warmed]);
  await menu.getByRole("menuitem", { name: "Wings Unfold", exact: true }).click();
  await expect.poll(() => state.jobs.length).toBe(2);
  expect(state.jobs[1].input.writing).toMatchObject({
    kind: "animate",
    theme: "custom",
    instruction: "The bird spreads its wings and takes off.",
  });
});

test("Suggestions show why Studio has none, and no ideas show", async ({ page }, testInfo) => {
  await openViewer(page);
  await serveTemplates(page);
  await page.goto("/images");
  await page.getByRole("button", { name: "Open image: Amber Bird", exact: true }).click();
  const viewer = page.getByRole("dialog", { name: "Generation", exact: true });
  const reason = "Like a few results so Studio learns your taste.";
  const menu = await viewerChangeMenu(page);
  await menu.getByRole("menuitem", { name: "Suggestions", exact: true }).press("Enter");
  const status = menu.getByRole("menuitem", { name: reason, exact: true });
  await expect(status).toBeVisible();
  await expect(status).toBeDisabled();
  await page.keyboard.press("Escape");
  if (!testInfo.project.use.isMobile) {
    await expect(status).toBeHidden();
    await expect(menu).toBeVisible();
    await page.keyboard.press("Escape");
  }
  await expect(menu).toBeHidden();
  await closeTextEditor(page, "Prompt");
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();
  await expect(page).toHaveURL(/\/images$/);
  await expandComposer(page);
  await page.getByRole("textbox", { name: "Prompt", exact: true }).click();
  const ideas = await promptMenu(page, "Prompt");
  await expect(ideas.getByRole("menuitem", { name: reason, exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");
  await finishTyping(page);
  await expect(page.getByRole("button", { name: "Recent", exact: true })).toBeVisible();
});

test("Review stays off after editing and Reset, while an explicit opt-in preserves the current prompt for Undo", async ({
  page,
}, testInfo) => {
  const state = await openViewer(page);
  const asked: any[] = [];
  await page.route("**/api/suggestions", (route) => {
    const body = route.request().postDataJSON();
    asked.push(body);
    return route.fulfill({
      json: {
        suggestions: body.surface === "change" ? [{ action: body.actions[0], ...steps[2] }] : steps,
      },
    });
  });
  await page.goto("/images");
  await page.getByRole("button", { name: "Open image: Amber Bird", exact: true }).click();
  const viewer = page.getByRole("dialog", { name: "Generation", exact: true });
  const phone = testInfo.project.use.isMobile;
  const editPrompt = async (value: string) => {
    const field = viewer.getByRole("textbox", { name: "Prompt", exact: true });
    if (phone) await field.click();
    const surface = phone ? page.getByRole("dialog", { name: "Prompt", exact: true }) : viewer;
    const input = surface.getByRole("textbox", { name: "Prompt", exact: true });
    if (phone) await input.click();
    await input.fill(value);
    await expect(input).toHaveValue(value);
    return surface;
  };
  const edited = "An amber bird over a misty harbour";
  const surface = await editPrompt("An amber bird in bright sunlight");
  await surface.getByRole("button", { name: "Reset", exact: true }).click();
  await closeTextEditor(page, "Prompt");
  let menu = await viewerChangeMenu(page);
  const review = () => menu.getByRole("menuitem", { name: "Review Prompt", exact: true });
  await expect(review()).toHaveAttribute("aria-checked", "false");
  await review().click();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await editPrompt(edited);
  await closeTextEditor(page, "Prompt");
  menu = await viewerChangeMenu(page);
  await expect(review()).toHaveAttribute("aria-checked", "true");
  await expect(menu.getByRole("menuitem", { name: "Suggestions", exact: true })).toHaveCount(0);
  await expect(menu.getByRole("menuitem", { name: "Night Version", exact: true })).toBeVisible();
  await expect
    .poll(() => asked.filter((body) => body.surface === "viewer").at(-1))
    .toMatchObject({
      prompt: edited,
      itemId: "hub",
    });
  await menu.getByRole("menuitem", { name: "Night Version", exact: true }).click();
  await expect(viewer.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    steps[2].prompt,
  );
  expect(asked.find((body) => body.surface === "change")).toMatchObject({
    prompt: edited,
    itemId: "hub",
    request: steps[2].request,
  });
  expect(state.jobs).toHaveLength(1);
  await viewer.getByRole("button", { name: "AI for Prompt", exact: true }).click();
  await page.getByRole("menuitem", { name: "Undo", exact: true }).click();
  await expect(viewer.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(edited);
  menu = await viewerChangeMenu(page);
  await review().click();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await viewerAction(page, "Animate");
  menu = page.getByRole("menu", { name: "Animate", exact: true });
  await expect(review()).toHaveAttribute("aria-checked", "false");
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  menu = await viewerChangeMenu(page, "Recreate");
  await expect(review()).toHaveAttribute("aria-checked", "false");
  await expect(menu.getByRole("menuitem", { name: "Night Version", exact: true })).toBeEnabled();
  await expect(menu.getByRole("menuitem").nth(-2)).toHaveText("Compare in Composer");
  await expect(menu.getByRole("menuitem").last()).toHaveText("Recreate in Composer");
  await menu.getByRole("menuitem", { name: "Night Version", exact: true }).click();
  await expect.poll(() => state.jobs.length).toBe(2);
  expect(asked.filter((body) => body.surface === "change").at(-1)).toMatchObject({
    actions: ["recreate"],
    request: steps[2].request,
  });
  expect(state.jobs[1]).toMatchObject({
    operation: "image",
    input: { prompt: steps[2].prompt, referenceAssets: [], seed: 1234567 },
  });
  await expect(viewer.getByLabel("Proposed Action", { exact: true })).toHaveCount(0);
});

test("Usage statistics count visible Suggestions and selections without sending result context", async ({
  page,
}) => {
  const state = await openViewer(page);
  state.preferences.collectUsageStatistics = true;
  await serveTemplates(page);
  const asked = await suggest(page);
  const events: unknown[] = [];
  await page.route("**/api/usage-statistics", (route) => {
    events.push(route.request().postDataJSON());
    return route.fulfill({ status: 204 });
  });
  await page.goto("/images");
  await page.getByRole("button", { name: "Open image: Amber Bird", exact: true }).click();
  const menu = await viewerChangeMenu(page);
  await expect.poll(() => asked.some((body) => body.action === "edit")).toBe(true);
  await expect(menu.getByRole("menuitem", { name: "Suggestions", exact: true })).toBeEnabled();
  expect(events).toEqual([]);

  await expandAssistantMenu(menu, "Suggestions");
  await expect
    .poll(() => events)
    .toEqual([
      {
        action: "suggestions-opened",
        surface: "viewer",
        outcome: "ready",
        wait: expect.any(String),
      },
    ]);
  await menu.getByRole("menuitem", { name: steps[0].label, exact: true }).click();
  await expect
    .poll(() => events)
    .toEqual([
      {
        action: "suggestions-opened",
        surface: "viewer",
        outcome: "ready",
        wait: expect.any(String),
      },
      { action: "suggestion-picked", surface: "viewer", outcome: "selected", wait: "none" },
    ]);
});

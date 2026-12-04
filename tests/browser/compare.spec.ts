import { type Page, expect, test } from "@playwright/test";

import {
  closeLoras,
  create,
  finishTyping,
  fixtures,
  image,
  openLoraChoices,
  openNav,
  openReferenceChoices,
  profiles,
  section,
  selectionMenuItem,
  serveProfiles,
  stamp,
  viewerAction,
} from "./fixtures";

const compareChip = (page: Page) =>
  page
    .getByRole("group", { name: "Generation Inputs", exact: true })
    .getByRole("button", { name: /^Compare\b/ });
const openCompare = async (page: Page) => {
  await compareChip(page).click();
  return page.getByRole("dialog", { name: "Compare", exact: true });
};
// Choices apply as they are made; Done only closes the popup.
const axis = async (page: Page, name: string) => {
  const setup = await openCompare(page);
  await setup.getByRole("combobox", { name: "What to Vary", exact: true }).click();
  await page.getByRole("option", { name, exact: true }).click();
  return setup;
};
const done = async (page: Page) => {
  const setup = page.getByRole("dialog", { name: "Compare", exact: true });
  await setup.getByRole("button", { name: "Done", exact: true }).click();
  await expect(setup).toBeHidden();
};
const clearComparison = async (page: Page) => {
  const setup = await openCompare(page);
  await setup.getByRole("button", { name: "Clear", exact: true }).click();
  const whatToVary = setup.getByRole("combobox", { name: "What to Vary", exact: true });
  await expect(whatToVary).toHaveValue("");
  await whatToVary.press("Escape");
  await expect(setup).toBeHidden();
};
const expectVariantCount = (page: Page, count: number) =>
  expect(compareChip(page)).toHaveText(count ? `Compare · ${count}` : "Compare");
const submitCompare = (page: Page) =>
  page
    .getByRole("group", { name: "Generation Actions", exact: true })
    .getByRole("button", { name: "Generate Images", exact: true });
const runComparison = async (page: Page) => {
  await finishTyping(page);
  await submitCompare(page).click();
};
const prompt = (page: Page) => page.getByRole("textbox", { name: "Prompt", exact: true });

test("Comparisons return to the opened card in the filtered gallery @shared", async ({ page }) => {
  await fixtures(page);
  const comparison = {
    id: "garden-study",
    title: "Garden Study",
    createdAt: stamp,
    seed: "1",
    variants: ["Backlit", "Overcast"].map((label, index) => ({
      jobId: `study-job-${index}`,
      label,
      item: {
        id: `study-${index}`,
        type: "image",
        status: "done",
        url: image,
        thumbnailUrl: image,
        width: 800,
        height: 600,
      },
    })),
  };
  await page.route("**/api/comparisons", (route) =>
    route.fulfill({ json: { comparisons: [comparison] } }),
  );
  await page.route("**/api/comparisons/garden-study", (route) =>
    route.fulfill({ json: comparison }),
  );

  await page.goto("/images/comparisons?q=Overcast");
  const card = page.getByRole("button", { name: "Open Comparison: Garden Study" });
  await card.click();
  await expect(page).toHaveURL(/\/compare\/garden-study$/);
  await expect(page.getByRole("heading", { name: "Garden Study" })).toBeVisible();
  await page.getByRole("link", { name: "Back to Comparisons" }).click();
  await expect(page).toHaveURL(/\/images\/comparisons\?q=Overcast$/);
  await expect(card).toBeFocused();
  await card.click();
  await page.goBack();
  await expect(page).toHaveURL(/\/images\/comparisons\?q=Overcast$/);
  await expect(card).toBeFocused();
});

test("A comparison names its blocked variant and only sends each model's compatible LoRAs", async ({
  page,
  isMobile,
}) => {
  const state = await fixtures(page);
  await serveProfiles(page, [
    profiles[0],
    {
      ...profiles[2],
      mediaInputs: [{ id: "image", role: "start", required: true }],
      capabilities: { ...profiles[2].capabilities, lora: false },
      options: { ...profiles[2].options, loras: [] },
    },
  ]);
  state.gallery.push({
    id: "comparison-reference",
    jobId: "reference-job",
    type: "image",
    status: "done",
    url: image,
    thumbnailUrl: image,
    prompt: "Copper fox reference",
    width: 1024,
    height: 1024,
    createdAt: stamp,
  });
  await create(page);
  await finishTyping(page);
  const missingPrompt = "Describe what you want to create.";
  await expect(
    page.getByRole("button", { name: "Generate Image", exact: true }),
  ).toHaveAccessibleDescription(missingPrompt);
  await prompt(page).fill("Draw a copper fox");
  await openLoraChoices(page);
  await page.getByRole("button", { name: "Detail Slider", exact: true }).click();
  await closeLoras(page);
  const models = await axis(page, "Model");
  await models.getByRole("checkbox", { name: "Image Fast", exact: true }).check();
  await done(page);

  const reason = "Variant B: Add a reference image.";
  await expect(submitCompare(page)).toHaveAccessibleDescription(reason);
  await expect(submitCompare(page)).toBeDisabled();
  if (isMobile) await expect(page.getByText(reason, { exact: true })).toBeInViewport();
  await openReferenceChoices(page);
  await page
    .getByRole("button", { name: "Use reference: Copper Fox Reference", exact: true })
    .click();
  await expect(page.getByRole("dialog", { name: "References", exact: true })).toBeHidden();
  await runComparison(page);
  await expect.poll(() => state.comparisons.length).toBe(1);
  expect(
    state.comparisons[0].requests.map((variant: any) => [variant.label, variant.input.loras]),
  ).toEqual([
    [
      "Image Quality · Detail Slider 0.8 · 20 Steps",
      [{ name: "detail.safetensors", strength: 0.8, enabled: true, triggers: true }],
    ],
    ["Image Fast · Without Selected LoRA · 4 Steps", []],
  ]);
});

test("Every compared variant runs on the composer's settings, changing only the chosen axis", async ({
  page,
}, testInfo) => {
  const state = await fixtures(page);
  await create(page);
  await prompt(page).fill("A copper fox");
  await openLoraChoices(page);
  await page
    .getByRole("list", { name: "LoRA Choices", exact: true })
    .getByRole("button", { name: "Detail Slider", exact: true })
    .click();
  await closeLoras(page);

  // Picking an axis applies at once; a model comparison waits for a second model.
  const models = await axis(page, "Model");
  await expectVariantCount(page, 1);
  await expect(submitCompare(page)).toHaveAttribute("aria-disabled", "true");
  await models.getByRole("checkbox", { name: "Image Fast", exact: true }).check();
  await done(page);
  await expectVariantCount(page, 2);
  // A change in the composer reaches every variant, and no control edits one alone.
  await prompt(page).fill("A silver fox");
  await expect(page.getByRole("radiogroup", { name: "Variant", exact: true })).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "Variant", exact: true })).toHaveCount(0);

  // The draft keeps its comparison across a reload.
  await page.reload();
  await expectVariantCount(page, 2);
  if (testInfo.project.use.isMobile) {
    const controls = page.getByRole("group", { name: "Generation Actions", exact: true });
    await expect(
      controls.getByRole("radiogroup", { name: "Generation Output", exact: true }),
    ).toBeInViewport();
    await expect(controls.getByRole("button", { name: "Clear", exact: true })).toBeInViewport();
    await expect(submitCompare(page)).toBeInViewport();
    expect(await controls.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    );
  }
  await runComparison(page);

  await expect(page).toHaveURL(/\/compare\/compare-1$/);
  const [run] = state.comparisons;
  expect(run.axis).toBe("Model");
  expect(
    run.requests.map((variant: any) => [
      variant.label,
      variant.input.profileId,
      variant.input.prompt,
      variant.input.loras.map((lora: any) => lora.name),
      variant.input.count,
    ]),
  ).toEqual([
    ["Image Quality · 20 Steps", "image:test", "A silver fox", ["detail.safetensors"], 1],
    ["Image Fast · 4 Steps", "image:fast", "A silver fox", ["detail.safetensors"], 1],
  ]);
  expect(run.requests[0].input.seed).toBe(run.requests[1].input.seed);
  await expect(
    page.getByRole("radio", {
      name: testInfo.project.use.isMobile ? "Scroll" : "Side by Side",
      exact: true,
    }),
  ).toBeChecked();
  await expect(page.getByRole("heading", { name: "Which Model?", exact: true })).toBeVisible();

  // Picking the winner likes it. Recreate in Composer brings the picked variant into the draft.
  await page.getByRole("button", { name: "Show Image Fast · 4 Steps", exact: true }).click();
  await page
    .getByRole("button", { name: "Pick Image Fast · 4 Steps as Winner", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Clear Winner Image Fast · 4 Steps", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  expect(run.vote).toBe(run.jobIds[1]);
  expect(state.gallery.find((item) => item.jobId === run.jobIds[1]).rating).toBe("liked");
  await page.getByRole("button", { name: "Recreate in Composer", exact: true }).click();
  await expect(page).toHaveURL(/\/images$/);
  await expect(prompt(page)).toHaveValue("A silver fox");
  await expect(page.getByRole("combobox", { name: "Model", exact: true })).toContainText(
    "Image Fast",
  );
  await expect(page.getByRole("button", { name: "Clear Seed 4242", exact: true })).toBeVisible();
  await expectVariantCount(page, 0);
});

test("Compare ▾ varies each line of the prompt, then seeds @shared", async ({ page }) => {
  const state = await fixtures(page);
  await create(page);
  await prompt(page).fill("A copper fox\nA silver fox\nA golden fox");
  await axis(page, "Prompt");
  await done(page);
  await expectVariantCount(page, 3);
  await prompt(page).fill("A copper fox\nA silver fox");
  await expectVariantCount(page, 2);

  // Clear ends the comparison; another axis starts afresh.
  await clearComparison(page);
  await expectVariantCount(page, 0);
  await prompt(page).fill("A golden fox");
  const setup = await axis(page, "Seed");
  await setup.getByRole("textbox", { name: "Seeds", exact: true }).fill("3");
  await done(page);
  await expectVariantCount(page, 3);
  await runComparison(page);
  await expect(page).toHaveURL(/\/compare\/compare-1$/);
  const requests = state.comparisons[0].requests;
  expect(requests.map((variant: any) => variant.input.prompt)).toEqual(
    Array(3).fill("A golden fox"),
  );
  expect(new Set(requests.map((variant: any) => variant.input.seed)).size).toBe(3);
  expect(requests.every((variant: any) => /^Seed \d+$/.test(variant.label))).toBe(true);
});

test("Compare ▾ selects all strengths and mixes the chosen LoRAs", async ({ page }) => {
  const state = await fixtures(page);
  await create(page);
  await prompt(page).fill("A copper fox");
  await openLoraChoices(page);
  await page
    .getByRole("list", { name: "LoRA Choices", exact: true })
    .getByRole("button", { name: "Detail Slider", exact: true })
    .click();
  await closeLoras(page);

  const setup = await openCompare(page);
  const whatToVary = setup.getByRole("combobox", { name: "What to Vary", exact: true });
  await expect(whatToVary).toBeInViewport();
  await whatToVary.click();
  await expect(setup.getByRole("option")).toHaveText([
    "LoRA",
    "Model",
    "Prompt",
    "Resolution",
    "Seed",
  ]);
  await setup.getByRole("option", { name: "LoRA", exact: true }).click();
  await setup.getByRole("checkbox", { name: "Detail Slider", exact: true }).check();
  await setup.getByRole("checkbox", { name: "Soft Style", exact: true }).check();
  const detail = setup.getByRole("group", { name: "Detail Slider", exact: true });
  const soft = setup.getByRole("group", { name: "Soft Style", exact: true });
  await expect(detail.getByText("Supports -3 to 10.", { exact: true })).toBeVisible();
  const detailAll = detail.getByRole("button", { name: "Select All", exact: true });
  const softAll = soft.getByRole("button", { name: "Select All", exact: true });
  await detailAll.click();
  await expect(detail.getByRole("checkbox", { name: "10", exact: true })).toBeChecked();
  await setup.getByRole("checkbox", { name: "Mix Selected LoRAs", exact: true }).check();
  await soft.getByText("0.25", { exact: true }).click();
  await soft.getByText("0.5", { exact: true }).click();
  await expectVariantCount(page, 25);
  await expect(submitCompare(page)).not.toHaveAttribute("aria-disabled", "true");
  // An oversized set is visible as selected and stays blocked until enough strengths are removed.
  await softAll.click();
  await expect(
    setup.getByText("65 variants · choose 2–26. Everything else follows the composer.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(submitCompare(page)).toHaveAttribute("aria-disabled", "true");
  await detail.getByRole("button", { name: "Select None", exact: true }).click();
  await detail.getByText("0.8", { exact: true }).click();
  await detail.getByText("2", { exact: true }).click();
  await soft.getByRole("button", { name: "Select None", exact: true }).click();
  await soft.getByText("1", { exact: true }).click();
  await done(page);
  await expectVariantCount(page, 3);
  await runComparison(page);
  await expect(page).toHaveURL(/\/compare\/compare-1$/);
  const requests = state.comparisons[0].requests;
  expect(
    requests.map((variant: any) => [
      variant.label,
      variant.input.profileId,
      variant.input.prompt,
      variant.input.loras.map((lora: any) => [lora.name, lora.strength]),
    ]),
  ).toEqual([
    ["Without Selected LoRAs", "image:test", "A copper fox", []],
    [
      "Detail Slider 0.8, Soft Style 1",
      "image:test",
      "A copper fox",
      [
        ["detail.safetensors", 0.8],
        ["soft-style.safetensors", 1],
      ],
    ],
    [
      "Detail Slider 2, Soft Style 1",
      "image:test",
      "A copper fox",
      [
        ["detail.safetensors", 2],
        ["soft-style.safetensors", 1],
      ],
    ],
  ]);
  expect(requests[0].input.seed).toBe(requests[1].input.seed);
});

test("Compare searches a long model list, reaches its last choice and retains the exact selected profiles", async ({
  page,
}, testInfo) => {
  const state = await fixtures(page);
  await serveProfiles(page, [
    profiles[0],
    ...Array.from({ length: 40 }, (_, index) => ({
      ...profiles[0],
      id: `image:candidate-${index}`,
      label: `Candidate ${String(index).padStart(2, "0")} · ${index === 39 ? "Quality" : "Fast"} · ComfyUI · 8 Steps · 4 References`,
    })),
  ]);
  await create(page);
  await prompt(page).fill("A copper fox");
  const setup = await axis(page, "Model");
  const search = setup.getByRole("textbox", { name: "Search Models", exact: true });
  if (testInfo.project.use.isMobile) await expect(search).not.toBeFocused();
  const scrollY = await page.evaluate(() => window.scrollY);
  const options = setup.getByRole("group", { name: "Models", exact: true });
  const last = options.getByRole("checkbox", { name: "Candidate 39 · Quality", exact: true });
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  expect(await page.evaluate(() => window.scrollY)).toBe(scrollY);
  await search.fill("Quality");
  await expect(options.getByRole("checkbox")).toHaveCount(1);
  await last.check();
  await done(page);
  await runComparison(page);
  await expect.poll(() => state.comparisons.length).toBe(1);
  expect(state.comparisons[0].requests.map((variant: any) => variant.input.profileId)).toEqual([
    "image:test",
    "image:candidate-39",
  ]);
});

test("Compare stages compatible LoRAs from an empty stack and only the model's native resolutions @shared", async ({
  page,
}) => {
  const state = await fixtures(page);
  await serveProfiles(page, [
    {
      ...profiles[0],
      native: { "2k": "yes" },
      aspectPresets: [{ label: "3:4", w: 768, h: 1024 }],
      constraints: {
        width: { min: 512, max: 2048, step: 16 },
        height: { min: 512, max: 2048, step: 16 },
      },
    },
  ]);
  await create(page);
  await prompt(page).fill("A copper fox");
  const loras = await axis(page, "LoRA");
  await loras.getByRole("checkbox", { name: "Detail Slider", exact: true }).check();
  await loras.getByRole("checkbox", { name: "Soft Style", exact: true }).check();
  await loras
    .getByRole("group", { name: "Detail Slider Strengths", exact: true })
    .getByText("2", { exact: true })
    .click();
  await done(page);
  await expectVariantCount(page, 4);
  // Resolution replaces the LoRA comparison, which left the composer's own stack empty.
  const resolutions = await axis(page, "Resolution");
  const sizes = resolutions.getByRole("group", { name: "Resolutions", exact: true });
  await expect(sizes.getByRole("checkbox")).toHaveCount(2);
  await sizes.getByRole("checkbox", { name: "1K", exact: true }).check();
  await sizes.getByRole("checkbox", { name: "2K", exact: true }).check();
  await done(page);
  await runComparison(page);
  await expect.poll(() => state.comparisons.length).toBe(1);
  const requests = state.comparisons[0].requests;
  expect(requests.map((variant: any) => [variant.input.width, variant.input.height])).toEqual([
    [768, 1024],
    [1536, 2048],
  ]);
  expect(requests.every((variant: any) => variant.input.loras.length === 0)).toBe(true);
  expect(requests[0].input.seed).toBe(requests[1].input.seed);
});

test("Test in the Library LoRA menu sweeps a LoRA's strength in the composer", async ({ page }) => {
  const state = await fixtures(page);
  await page.route("**/api/library/items", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            key: "loras/detail.safetensors",
            title: "Detail Slider",
            file: "detail.safetensors",
            folder: "loras",
            kind: "lora",
            installed: true,
          },
        ],
      },
    }),
  );
  await page.route("**/api/library/imports", (route) =>
    route.fulfill({
      json: {
        imports: [
          {
            id: "import-1",
            state: "ready",
            preset: { prompt: "A fox in fine detail", settings: {} },
            resources: [
              {
                name: "Detail",
                status: "installed",
                role: "lora",
                localName: "detail.safetensors",
              },
            ],
          },
        ],
      },
    }),
  );
  await page.goto("/images");
  await openNav(page, "Library");
  await section(page, "Library", "LoRAs");
  await page.getByRole("button", { name: "Actions for Detail Slider", exact: true }).click();
  await page.getByRole("menuitem", { name: "Test", exact: true }).click();
  await expect(prompt(page)).toHaveValue("A fox in fine detail");
  await expectVariantCount(page, 4);
  await runComparison(page);
  await expect(page).toHaveURL(/\/compare\//);
  expect(
    state.comparisons[0].requests.map((variant: any) => [
      variant.label,
      variant.input.loras.map((lora: any) => [lora.name, lora.strength]),
    ]),
  ).toEqual([
    ["Without Selected LoRA", []],
    ["Detail Slider -2", [["detail.safetensors", -2]]],
    ["Detail Slider 0.8", [["detail.safetensors", 0.8]]],
    ["Detail Slider 2", [["detail.safetensors", 2]]],
  ]);
});

test("Compare from a result keeps its seed, and Compare Again brings every variant back from the winner", async ({
  page,
}) => {
  const state = await fixtures(page);
  state.gallery.push({
    id: "source",
    jobId: "job-source",
    type: "image",
    status: "done",
    url: image,
    thumbnailUrl: image,
    prompt: "An amber bird",
    width: 1024,
    height: 1024,
    createdAt: stamp,
    settings: { profileId: "image:test", seed: 1234567, steps: 28, cfg: 5 },
  });
  await page.goto("/images");
  await page
    .getByRole("button", { name: "Open image: Amber Bird", exact: true })
    .click({ button: "right" });
  // Off the menu, so no submenu opens under the pointer and takes the next click as outside it.
  await page.mouse.move(0, 0);
  await expect(page.getByRole("menu")).toHaveCount(1);
  await page.getByRole("menuitem", { name: "Recreate", exact: true }).click();
  await page.getByRole("menuitem", { name: "Compare in Composer", exact: true }).click();
  // It compares seeds from the result's own, on its exact settings.
  await expectVariantCount(page, 4);
  await expect(page.getByRole("button", { name: "Clear Seed 1234567", exact: true })).toBeVisible();
  const setup = await openCompare(page);
  await setup.getByRole("textbox", { name: "Seeds", exact: true }).fill("3");
  await done(page);
  await prompt(page).fill("A jade bird");
  await runComparison(page);

  await expect(page).toHaveURL(/\/compare\/compare-1$/);
  const [run] = state.comparisons;
  const seeds = run.requests.map((variant: any) => variant.input.seed);
  expect(seeds[0]).toBe("1234567");
  expect(new Set(seeds).size).toBe(3);
  expect(run.requests.map((variant: any) => variant.input.prompt)).toEqual(
    Array(3).fill("A jade bird"),
  );
  expect(state.jobs.every((job: any) => job.parentItemId === "source")).toBe(true);
  await page.getByRole("button", { name: `Show Seed ${seeds[1]}`, exact: true }).click();
  await page.getByRole("button", { name: "Open", exact: true }).click();
  const viewer = page.getByRole("dialog", { name: "Generation", exact: true });
  await expect(viewer).toBeVisible();
  if (!test.info().project.use.isMobile) {
    // The first Escape closes the docked Details, the next the viewer.
    await page.keyboard.press("Escape");
    await expect(viewer).toBeVisible();
  }
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();
  await page.keyboard.press("2");
  await expect(
    page.getByRole("button", { name: `Clear Winner Seed ${seeds[1]}`, exact: true }),
  ).toBeAttached();

  // Compare Again brings the variants back, the winner first; one can go, and a change reaches all.
  await page.getByRole("button", { name: "Compare Again", exact: true }).click();
  await expect(prompt(page)).toHaveValue("A jade bird");
  await expectVariantCount(page, 3);
  const overview = await openCompare(page);
  await overview.getByRole("button", { name: "Remove Variant C", exact: true }).click();
  await expect(overview.getByRole("listitem")).toHaveCount(2);
  await done(page);
  await prompt(page).fill("A jade bird in flight");
  await runComparison(page);
  await expect(page).toHaveURL(/\/compare\/compare-2$/);
  expect(
    state.comparisons[1].requests.map((variant: any) => [variant.input.seed, variant.input.prompt]),
  ).toEqual([
    [seeds[1], "A jade bird in flight"],
    [seeds[0], "A jade bird in flight"],
  ]);
  expect(state.jobs.slice(3).map((job: any) => [job.parentJobId, job.parentItemId])).toEqual([
    [run.jobIds[1], `${run.jobIds[1]}:0`],
    [run.jobIds[1], `${run.jobIds[1]}:0`],
  ]);

  await page.getByRole("link", { name: "Source Comparison", exact: true }).click();
  await expect(page).toHaveURL(/\/compare\/compare-1$/);
  await page.getByRole("link", { name: "Back to Comparison", exact: true }).click();
  await expect(page).toHaveURL(/\/compare\/compare-2$/);

  // The run is a set in the gallery that links back to its comparison.
  await page.getByRole("link", { name: "Show in Gallery", exact: true }).click();
  await expect(page).toHaveURL(/\/images$/);
  // Its results keep the prompt's title; the variant's label is secondary.
  await page
    .getByRole("button", { name: "Open image: Jade Bird in Flight", exact: true })
    .first()
    .click();
  await expect(viewer.getByText(/^Seed \d+ · /).first()).toBeVisible();
  // The viewer's AI menu opens the comparison the image belongs to.
  const resultUrl = page.url();
  await viewerAction(page, "Discover");
  await page.getByRole("menuitem", { name: "Open Comparison", exact: true }).click();
  await expect(page).toHaveURL(/\/compare\/compare-2$/);
  await page.getByRole("link", { name: "Back to Result", exact: true }).click();
  await expect(page).toHaveURL(resultUrl);
  await expect(viewer.getByText(/^Seed \d+ · /).first()).toBeVisible();

  // Opening the result by its direct link also keeps it behind the comparison.
  await page.goto(resultUrl);
  await viewerAction(page, "Discover", "Open Comparison");
  await expect(page).toHaveURL(/\/compare\/compare-2$/);
  await page.getByRole("link", { name: "Back to Result", exact: true }).click();
  await expect(page).toHaveURL(resultUrl);
  await expect(viewer.getByText(/^Seed \d+ · /).first()).toBeVisible();
});

test("Compare Selected sets chosen images side by side, number keys pick the winner and the gallery finds it", async ({
  page,
}) => {
  const state = await fixtures(page);
  const result = (id: string, jobId: string, prompt: string) => ({
    id,
    jobId,
    type: "image",
    status: "done",
    url: image,
    thumbnailUrl: image,
    prompt,
    width: 1024,
    height: 1024,
    createdAt: stamp,
    settings: { profileId: "image:test", seed: 7 },
  });
  state.gallery.push(
    result("batch-0", "job-batch", "A tin owl"),
    result("batch-1", "job-batch", "A glass owl"),
    result("single", "job-single", "A felt owl"),
  );
  await page.goto("/images");
  await expect(
    page.getByRole("button", { name: "Open image: Felt Owl", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Select Items", exact: true }).click();
  const pick = (title: string) =>
    page.getByRole("button", { name: `Select image: ${title}`, exact: true }).click();
  await pick("Tin Owl");
  await pick("Glass Owl");
  await (await selectionMenuItem(page, "Recreate", "Compare")).click();

  await expect(page).toHaveURL(/\/compare\/compare-1$/);
  expect(state.comparisons[0].itemIds).toEqual(["batch-0", "batch-1"]);
  await expect(page.getByRole("button", { name: "Show Variant A", exact: true })).toBeVisible();
  // Number keys wait while a vote saves and its views refresh, as its button shows.
  await page.keyboard.press("2");
  await expect(
    page.getByRole("button", { name: "Clear Winner Variant B", exact: true }),
  ).toBeEnabled();
  expect(state.comparisons[0].vote).toBe("job-batch");
  expect(state.comparisons[0].winnerItemId).toBe("batch-1");
  await page.keyboard.press("1");
  const winnerA = page.getByRole("button", { name: "Clear Winner Variant A", exact: true });
  await expect(winnerA).toHaveAttribute("aria-pressed", "true");
  await expect(winnerA).toBeEnabled();
  expect(state.comparisons[0].winnerItemId).toBe("batch-0");
  await page.keyboard.press("1");
  await expect(
    page.getByRole("button", { name: "Pick Variant A as Winner", exact: true }),
  ).toHaveAttribute("aria-pressed", "false");
  expect(state.comparisons[0].winnerItemId).toBeNull();

  // The Comparisons view lists the new comparison, covered by its first variant.
  await page.getByRole("link", { name: "Back to Comparisons", exact: true }).click();
  await expect(page.getByRole("button", { name: "Gallery View", exact: true })).toHaveText(
    "Comparisons",
  );
  await expect(
    page.getByRole("button", { name: "Open Comparison: Tin Owl", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Open image: Felt Owl", exact: true })).toHaveCount(
    0,
  );
});

test("Compare Again submits each saved strength for the same reference image @shared", async ({
  page,
}) => {
  const state = await fixtures(page);
  const referenceAssets = [0.25, 0.75].map((strength) => [
    { slot: "image", assetId: "portrait", strength },
  ]);
  const items = referenceAssets.map((assets, index) => ({
    id: `portrait-study-${index}`,
    jobId: `portrait-job-${index}`,
    type: "image",
    status: "done",
    url: image,
    thumbnailUrl: image,
    prompt: "A portrait by a window",
    width: 1024,
    height: 1024,
    createdAt: stamp,
    settings: { profileId: "image:test", seed: "12", referenceAssets: assets },
  }));
  state.gallery.push(...items);
  state.comparisons.push({
    id: "portrait-study",
    seed: "12",
    jobIds: items.map(({ jobId }) => jobId),
    requests: items.map(({ prompt }) => ({ input: { prompt } })),
    labels: ["Low Strength", "High Strength"],
    vote: null,
  });
  await page.goto("/compare/portrait-study");
  await page.getByRole("button", { name: "Compare Again", exact: true }).click();
  await expectVariantCount(page, 2);
  await runComparison(page);
  await expect(page).toHaveURL(/\/compare\/compare-2$/);
  expect(
    state.comparisons[1].requests.map(
      ({ input }: { input: { referenceAssets: unknown } }) => input.referenceAssets,
    ),
  ).toEqual(referenceAssets);
});

test("Details opens the exact comparison variant and keeps the result set accessible", async ({
  page,
}) => {
  const state = await fixtures(page);
  const resultSet = { id: "owl-comparison", title: "Owl Studies" };
  const checkpoint = "owl_texture_portrait_documentary_study_experiment_checkpoint_int8_convrot";
  const items = ["A tin owl", "A glass owl"].map((prompt, index) => ({
    id: `owl-${index}`,
    jobId: `owl-job-${index}`,
    type: "image",
    status: "done",
    url: image,
    thumbnailUrl: image,
    prompt,
    width: 1024,
    height: 1024,
    createdAt: stamp,
    resultSet: { ...resultSet, index },
    settings: {
      profileId: "image:test",
      profileBackend: index === 0 ? "radiance" : "comfyui",
      modelName: index === 0 ? "owl-iq8r" : `models/${checkpoint}.safetensors`,
    },
  }));
  state.gallery.push(...items);
  state.comparisons.push({
    id: resultSet.id,
    jobIds: items.map(({ jobId }) => jobId),
    requests: items.map(({ prompt }) => ({ input: { prompt } })),
    labels: ["Variant A", "Variant B"],
    vote: null,
  });
  await page.goto("/compare/owl-comparison");
  await page.getByText("Side by Side", { exact: true }).click();
  // Each run names its model in words, without its folder, extension or quantisation.
  const radiance = page.getByText("Backend: Radiance · Model: Owl", { exact: true });
  const comfyui = page.getByText(
    "Backend: ComfyUI · Model: Owl Texture Portrait Documentary Study Experiment Checkpoint",
    { exact: true },
  );
  await expect(radiance).toBeVisible();
  await expect(comfyui).toBeVisible();
  expect(await comfyui.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
    true,
  );
  await page.getByRole("button", { name: "Show Variant B", exact: true }).click();
  const compareDetails = page.getByRole("button", { name: "Generation Details", exact: true });
  await compareDetails.click();
  await expect(page.getByText("A glass owl", { exact: true })).toBeVisible();
  if (test.info().project.use.isMobile) {
    await page.getByRole("button", { name: "Close Details", exact: true }).click();
  } else {
    await page.getByRole("button", { name: "Show Variant A", exact: true }).click();
    await expect(page.getByText("A tin owl", { exact: true })).toBeVisible();
    await compareDetails.click();
  }
  await page.getByText("Split", { exact: true }).click();
  await expect(radiance).toBeVisible();
  await expect(comfyui).toBeVisible();
  await page.getByText("Scroll", { exact: true }).click();
  await page.goto("/images");
  await page.getByRole("button", { name: "Open image: Glass Owl", exact: true }).click();
  const resultURL = page.url();
  const viewer = page.getByRole("dialog", { name: "Generation", exact: true });
  const details = viewer.getByRole("button", { name: "Generation Details", exact: true });
  await details.click();
  await expect(page.getByRole("link", { name: "Owl Studies", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Open Comparison", exact: true }).click();
  await expect(page.getByText("Image 2 of 2", { exact: true })).toBeVisible();
  await expect(comfyui).toBeVisible();
  await expect(page.getByRole("link", { name: "Show in Gallery", exact: true })).toBeVisible();

  const tile = page.getByRole("button", { name: "Open Variant B", exact: true });
  await tile.click();
  await viewer.getByRole("button", { name: "Close Generation", exact: true }).click();
  await expect(tile).toBeFocused();
  const openFromDock = page.getByRole("button", { name: "Open", exact: true });
  await expect(openFromDock).toHaveAccessibleDescription("Variant B");
  await openFromDock.click();
  await page.getByRole("button", { name: "Close Generation", exact: true }).click();
  await expect(openFromDock).toBeFocused();
  await page.getByRole("link", { name: "Back to Result", exact: true }).click();
  await expect(page).toHaveURL(resultURL);
  await expect(
    viewer.getByRole("group", { name: "Viewer Header" }).getByText("Glass Owl", { exact: true }),
  ).toBeVisible();
});

test("The viewer shows a comparison's sides together, picks one and lists its shortcuts @shared", async ({
  page,
}) => {
  const state = await fixtures(page);
  const items = ["A tin owl", "A glass owl"].map((prompt, index) => ({
    id: `side-owl-${index}`,
    jobId: `side-owl-job-${index}`,
    type: "image",
    status: "done",
    url: image,
    thumbnailUrl: image,
    prompt,
    width: index ? 768 : 1024,
    height: 1024,
    createdAt: stamp,
  }));
  state.gallery.push(...items);
  state.comparisons.push({
    id: "side-owls",
    jobIds: items.map(({ jobId }) => jobId),
    requests: items.map(({ prompt }) => ({ input: { prompt } })),
    labels: ["Variant A", "Variant B"],
    vote: null,
  });
  await page.goto("/compare/side-owls");
  await page.getByRole("button", { name: "Open", exact: true }).click();
  const viewer = page.getByRole("dialog", { name: "Generation", exact: true });
  await viewer.getByRole("button", { name: "Side by Side", exact: true }).click();
  const sides = viewer.getByRole("group", { name: "Sides", exact: true });
  const first = sides.getByRole("button", { name: "Variant A", exact: true });
  const second = sides.getByRole("button", { name: "Variant B", exact: true });
  await expect(first).toHaveAttribute("aria-pressed", "true");
  // Each side keeps its own aspect at one height.
  const [a, b] = await Promise.all([first.boundingBox(), second.boundingBox()]);
  expect(Math.round(a!.height)).toBe(Math.round(b!.height));
  expect(a!.width).toBeGreaterThan(b!.width);

  // The picked side is the one the viewer's actions and Details answer for.
  const shown = viewer.getByRole("status", { name: "Current Result", exact: true });
  await second.click();
  await expect(second).toHaveAttribute("aria-pressed", "true");
  await expect(shown).toHaveText("Variant B");
  await page.keyboard.press("1");
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("ArrowRight");
  await expect(second).toBeFocused();
  await page.keyboard.press("Space");
  await expect(second).toHaveAttribute("aria-pressed", "true");

  // Z shows the focused side alone, and Escape steps back to the sides once Details is closed.
  const details = viewer.getByRole("button", { name: "Generation Details", exact: true });
  if ((await details.getAttribute("aria-expanded")) === "true") await details.click();
  await second.focus();
  await page.keyboard.press("z");
  await expect(sides).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(sides).toBeVisible();
  await first.dblclick();
  await expect(sides).toBeHidden();
  await expect(shown).toHaveText("Variant A");

  await page.keyboard.press("?");
  const shortcuts = page.getByRole("dialog", { name: "Shortcuts" });
  await expect(shortcuts).toContainText("Pick a Side");
  await page.keyboard.press("Escape");
  await expect(shortcuts).toBeHidden();
  await expect(viewer).toBeVisible();
});

test("Recreate in Composer opens the video draft from a saved comparison", async ({ page }) => {
  const state = await fixtures(page);
  const variants = ["A slow pan over a bay", "A wide shot of a bay"].map((prompt, index) => ({
    id: `clip-${index}`,
    jobId: `clip-job-${index}`,
    type: "video",
    status: "done",
    url: "/test-media/clip.mp4",
    thumbnailUrl: image,
    prompt,
    width: 512,
    height: 512,
    createdAt: stamp,
    settings: { profileId: "video:test" },
  }));
  state.gallery.push(...variants);
  state.comparisons.push({
    id: "clip-comparison",
    jobIds: variants.map(({ jobId }) => jobId),
    requests: variants.map(({ prompt }) => ({ input: { prompt } })),
    labels: ["A", "B"],
    dream: { question: "Which Video?" },
  });
  await page.goto("/compare/clip-comparison");
  await expect(page.getByRole("heading", { name: "Which Video?", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Compare Again", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Recreate in Composer", exact: true }).click();
  await expect(page).toHaveURL(/\/videos$/);
  await expect(prompt(page)).toHaveValue(variants[0].prompt);
});

test("Recreate On runs each selected image again on another model beside its original", async ({
  page,
}) => {
  const state = await fixtures(page);
  for (const [id, prompt] of [
    ["tin", "A tin owl"],
    ["felt", "A felt owl"],
  ]) {
    const settings = {
      profileId: "retired-model",
      profileName: "Image Quality",
      seed: 7,
      count: 2,
    };
    const item = {
      id,
      jobId: `job-${id}`,
      type: "image",
      status: "done",
      url: image,
      thumbnailUrl: image,
      prompt,
      width: 832,
      height: 1216,
      createdAt: stamp,
      settings,
    };
    state.jobs.push({
      id: item.jobId,
      jobId: item.jobId,
      sessionId: "session-owls",
      status: "completed",
      operation: "image",
      input: { kind: "image", prompt, ...settings },
      items: [item],
      outputs: [item],
      createdAt: stamp,
      updatedAt: stamp,
    });
    state.gallery.push(item);
  }
  await page.goto("/images");
  await page.getByRole("button", { name: "Select Items", exact: true }).click();
  for (const title of ["Tin Owl", "Felt Owl"])
    await page.getByRole("button", { name: `Select image: ${title}`, exact: true }).click();
  await (await selectionMenuItem(page, "Recreate", "Recreate On…")).click();
  const dialog = page.getByRole("dialog", { name: "Recreate On", exact: true });
  await expect(dialog.getByRole("button", { name: "Recreate", exact: true })).toBeDisabled();
  await dialog.getByRole("combobox", { name: "Model", exact: true }).click();
  await page.getByRole("option", { name: /^Image Fast/ }).click();
  await dialog.getByRole("button", { name: "Recreate", exact: true }).click();
  // Several comparisons wait in Comparisons, each the original beside its new run.
  await expect(page).toHaveURL(/\/images\/comparisons$/);
  expect(state.jobs.slice(2)).toMatchObject(
    ["tin", "felt"].map((id) => ({
      sessionId: "session-owls",
      parentItemId: id,
      input: {
        profileId: "image:fast",
        prompt: id === "tin" ? "A tin owl" : "A felt owl",
        seed: 7,
        count: 1,
      },
    })),
  );
  expect(state.comparisons.map(({ jobIds, itemIds, labels }) => [jobIds, itemIds, labels])).toEqual(
    ["tin", "felt"].map((id, index) => [
      [`job-${id}`, state.jobs[index + 2].id],
      [id, ""],
      ["Image Quality", "Image Fast"],
    ]),
  );
});

test("Variants of a result show their numbers, the axis they vary and propose a pick for the brief", async ({
  page,
}, testInfo) => {
  const state = await fixtures(page);
  const names = ["Blue Hour", "Golden Dusk", "Midday"];
  const items = names.map((name, index) => ({
    id: `variant-${index}:0`,
    jobId: `variant-${index}`,
    index: 0,
    number: 12 + index,
    status: "done",
    type: "image",
    url: image,
    thumbnailUrl: image,
    prompt: `A fox at ${name.toLowerCase()}`,
    width: 1024,
    height: 1024,
    createdAt: stamp,
    settings: { profileId: "image:test", seed: "7" },
  }));
  state.gallery.unshift(...items);
  const comparison = (winner?: (typeof items)[number], proposal?: object) => ({
    id: "fox-options",
    createdAt: stamp,
    seed: "7",
    axis: "lighting",
    title: "Compare Lighting: Fox at Dusk",
    vote: winner?.jobId ?? null,
    winnerItemId: winner?.id ?? null,
    variants: items.map((item, index) => ({
      jobId: item.jobId,
      label: `${"ABC"[index]} · ${names[index]}`,
      item,
    })),
    ...(proposal ? { proposal } : {}),
  });
  await page.route("**/api/comparisons/fox-options", (route) =>
    route.fulfill({ json: comparison() }),
  );
  await page.route("**/api/comparisons/fox-options/vote", (route) =>
    route.fulfill({
      json: comparison(items[1], {
        projectId: "foxes",
        name: "Foxes",
      }),
    }),
  );
  await page.goto("/compare/fox-options");
  await expect(
    page.getByRole("heading", { name: "Compare Lighting: Fox at Dusk", exact: true }),
  ).toBeVisible();
  if (testInfo.project.use.isMobile) {
    const viewport = page.viewportSize()!;
    await page.setViewportSize({ width: 740, height: 320 });
    await expect(
      page.getByRole("region", { name: "Comparison Variants", exact: true }),
    ).toBeVisible();
    await page.getByText("Side by Side", { exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Show A · Blue Hour", exact: true }),
    ).toBeVisible();
    await page.getByText("Scroll", { exact: true }).click();
    await page.setViewportSize(viewport);
  }

  await page.getByText("Scroll", { exact: true }).click();
  const next = page.getByRole("button", { name: "Next Variant", exact: true });
  const track = page.getByRole("region", { name: "Comparison Variants", exact: true });
  await expect(track).toBeVisible();
  expect(
    await next.evaluate((button) => {
      if (!(button instanceof HTMLButtonElement)) return false;
      const row = document.querySelector<HTMLElement>('[aria-label="Comparison Variants"]')!;
      button.click();
      return Math.round(row.scrollLeft) === row.clientWidth;
    }),
  ).toBe(true);
  await expect(page.getByText("Image 2 of 3", { exact: true })).toBeVisible();
  const recreate = page.getByRole("button", { name: "Recreate in Composer", exact: true });
  await expect(recreate).toHaveAccessibleDescription("B · Golden Dusk");
  const filmstrip = page.getByRole("group", { name: "Choose Variant", exact: true });
  await expect(filmstrip.getByRole("button", { name: "Show B · Golden Dusk" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await filmstrip.getByRole("button", { name: "Show C · Midday" }).click();
  await expect(page.getByText("Image 3 of 3", { exact: true })).toBeVisible();

  await page.getByText("Split", { exact: true }).click();
  await page.getByRole("combobox", { name: "Second Variant", exact: true }).click();
  await page.getByRole("option", { name: "C · Midday", exact: true }).click();
  await expect(page.getByRole("button", { name: "Pick C · Midday as Winner" })).toBeVisible();
  await expect(recreate).toHaveAccessibleDescription("C · Midday");
  const comparisonImage = page.getByRole("img", { name: "C · Midday", exact: true });
  await comparisonImage.scrollIntoViewIfNeeded();
  const slider = page.getByRole("slider", { name: "Comparison Position", exact: true });
  await expect(slider).toHaveAttribute("aria-valuenow", "50");
  const handle = (await page.locator("[data-comparison-divider] > span").boundingBox())!;
  const picture = (await comparisonImage.boundingBox())!;
  const x = handle.x + handle.width / 2;
  const y = handle.y + handle.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(
    testInfo.project.use.isMobile ? x : picture.x + picture.width * 0.75,
    testInfo.project.use.isMobile ? picture.y + picture.height * 0.25 : y,
    { steps: 4 },
  );
  await page.mouse.up();
  await expect(slider).toHaveAttribute("aria-valuenow", "75");
  const splitVariant = page.getByRole("button", { name: "Open", exact: true });
  await splitVariant.click();
  await page
    .getByRole("dialog", { name: "Generation", exact: true })
    .getByRole("button", { name: "Close Generation", exact: true })
    .click();
  await expect(splitVariant).toBeFocused();
  await page.getByText("Side by Side", { exact: true }).click();
  await page.getByRole("button", { name: "Show B · Golden Dusk", exact: true }).click();

  // Picking one proposes it for the chat's project brief in Dream Suggestions.
  await page.getByRole("button", { name: "Pick B · Golden Dusk as Winner", exact: true }).click();
  await expect(
    page.getByText("Proposed for Foxes's brief in Dream Suggestions", { exact: true }),
  ).toBeVisible();

  // Details carry no result number.
  await page.getByRole("button", { name: "Open", exact: true }).click();
  const viewer = page.getByRole("dialog", { name: "Generation", exact: true });
  if (testInfo.project.use.isMobile)
    await viewer.getByRole("button", { name: "Generation Details", exact: true }).click();
  await expect(page.getByText("File Size", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("cell", { name: "#13", exact: true })).toHaveCount(0);
});

test("A large portrait comparison keeps its controls and detailed images available @shared", async ({
  page,
}) => {
  await fixtures(page);
  const name = "Compare Model: Copper Birds in a Rain-Slicked Courtyard";
  const variants = Array.from({ length: 10 }, (_, index) => {
    const file = `compare-portrait-${index}.png`;
    const profileName = `Portrait Model ${index + 1}`;
    return {
      jobId: `portrait-job-${index}`,
      label: `${String.fromCodePoint(65 + index)} · ${profileName}`,
      item: {
        id: `portrait-item-${index}`,
        type: "image",
        status: "done",
        url: `/comfy/view?filename=${file}`,
        thumbnailUrl: `/comfy/thumb?filename=${file}`,
        prompt: "A copper bird",
        width: 1920,
        height: 2880,
        settings: { profileName, modelName: file },
      },
    };
  });
  const originals = new Set<string | null>();
  const svg = (width: number, height: number) => ({
    contentType: "image/svg+xml",
    body: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#997b54"/></svg>`,
  });
  await page.route("**/comfy/thumb?filename=compare-portrait-*", (route) =>
    route.fulfill(
      new URL(route.request().url()).searchParams.has("size") ? svg(1600, 2400) : svg(256, 384),
    ),
  );
  await page.route("**/comfy/view?filename=compare-portrait-*", (route) => {
    if (!route.request().headers().range)
      originals.add(new URL(route.request().url()).searchParams.get("filename"));
    return route.fulfill(svg(1920, 2880));
  });
  await page.route("**/api/comparisons/portrait-comparison", (route) =>
    route.fulfill({
      json: {
        id: "portrait-comparison",
        title: name,
        seed: "42",
        prompt: "A copper bird",
        negative: "",
        variants,
      },
    }),
  );

  await page.setViewportSize({ width: 320, height: 750 });
  await page.goto("/compare/portrait-comparison");
  const heading = page.getByRole("heading", { name, exact: true });
  const again = page.getByRole("button", { name: "Compare Again", exact: true });
  const open = (index: number) =>
    page.getByRole("button", { name: `Open ${variants[index].label}`, exact: true });
  const show = (index: number) =>
    page.getByRole("button", { name: `Show ${variants[index].label}`, exact: true });
  const source = (target: ReturnType<typeof open>) =>
    target.evaluate((tile) => {
      const img = tile.querySelector<HTMLImageElement>("img:not([aria-hidden])")!;
      return { path: new URL(img.currentSrc || img.src).pathname, width: img.naturalWidth };
    });
  await page.getByText("Side by Side", { exact: true }).click();
  const first = show(0);
  const second = show(1);
  for (const { label } of variants.slice(0, 2)) {
    await expect(page.getByRole("button", { name: `Like ${label}`, exact: true })).toHaveCount(1);
  }
  const root = page.locator(":root");
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 750 });
    if (width < 400) await expect(root).toHaveAttribute("data-phone", "");
    else await expect(root).not.toHaveAttribute("data-phone", "");
    await expect(heading).toBeInViewport();
    await expect(again).toBeInViewport();
    await expect(page.getByRole("button", { name: "Dislike Comparison" })).toBeInViewport();
    const dock = page.getByRole("group", { name: "Variant Actions", exact: true });
    await expect(
      dock.getByRole("button", { name: "Recreate in Composer", exact: true }),
    ).toBeInViewport({ ratio: 1 });
    await expect(dock.getByRole("button", { name: "Open", exact: true })).toBeInViewport({
      ratio: 1,
    });
    const firstBounds = (await first.boundingBox())!;
    const secondBounds = (await second.boundingBox())!;
    expect(Math.abs(firstBounds.y - secondBounds.y)).toBeLessThan(2);
    await expect.poll(() => source(first)).toEqual({ path: "/comfy/thumb", width: 1600 });
  }
  await expect(page.getByText(/^Model:/)).toHaveCount(0);
  expect(originals.size).toBe(0);

  await page.setViewportSize({ width: 390, height: 750 });
  await expect(root).toHaveAttribute("data-phone", "");
  await page.getByText("Scroll", { exact: true }).click();
  await page.getByRole("button", { name: "Next Variant", exact: true }).click();
  await expect(page.getByText("Image 2 of 10", { exact: true })).toBeVisible();
  await expect.poll(() => source(open(1))).toEqual({ path: "/comfy/thumb", width: 1600 });
  expect(originals.size).toBe(0);

  await page.getByText("Split", { exact: true }).click();
  const splitZoom = page.getByRole("button", { name: "Change Comparison Zoom", exact: true });
  await expect.poll(() => source(splitZoom)).toEqual({ path: "/comfy/view", width: 1920 });
  await page.getByRole("combobox", { name: "Second Variant", exact: true }).click();
  await page.getByRole("option", { name: variants[9].label, exact: true }).click();
  const last = splitZoom.getByRole("img", { name: variants[9].label, exact: true });
  await expect
    .poll(() => last.evaluate((img) => (img as HTMLImageElement).naturalWidth))
    .toBe(1920);
  expect([...originals].sort()).toEqual([0, 1, 9].map((index) => `compare-portrait-${index}.png`));

  const openSelected = page.getByRole("button", { name: "Open", exact: true });
  await openSelected.click();
  const viewer = page.getByRole("dialog", { name: "Generation", exact: true });
  const viewerImage = viewer.getByRole("img", { name: "A copper bird", exact: true });
  const zoom = viewer.getByRole("button", { name: "Change Image Zoom", exact: true });
  await expect(viewerImage).toHaveAttribute("src", `${variants[9].item.thumbnailUrl}&size=display`);
  await zoom.press("Enter");
  await zoom.press("Enter");
  await expect(viewerImage).toHaveAttribute("src", variants[9].item.url);
  await viewer.getByRole("button", { name: "Close Generation", exact: true }).click();
  await expect(openSelected).toBeFocused();
});

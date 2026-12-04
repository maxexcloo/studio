import { expect, test } from "@playwright/test";

import type { Profile } from "../../frontend/src/types";
import {
  closeLoras,
  closePresets,
  closeReferences,
  create,
  expandComposer,
  finishTyping,
  fixtures,
  image,
  loadSaved,
  openPresets,
  openReferenceChoices,
  openTemplateGroup,
  pressGenerate,
  profiles,
  promptMenu,
  renamePreset,
  saveCurrent,
  serveProfiles,
  showLoraStack,
  showReferenceStack,
  showUploads,
  stamp,
  withSettings,
} from "./fixtures";

test("Changing the second encoder and weight type preserves the first encoder in generation", async ({
  page,
}) => {
  const state = await fixtures(page);
  const profile: Profile = {
    ...profiles[0],
    encoderSlots: [
      {
        slot: "clip",
        label: "CLIP Encoder",
        default: "clip-exact.safetensors",
        options: ["clip-exact.safetensors", "clip-other.safetensors"],
      },
      {
        slot: "t5",
        label: "T5 Encoder",
        default: "t5-default.safetensors",
        options: ["t5-default.safetensors", "t5-selected.safetensors"],
      },
    ],
    defaults: {
      ...profiles[0].defaults,
      textEncoder: "clip-exact.safetensors",
      weightDtype: "default",
    },
    options: { ...profiles[0].options, weightDtypes: ["default", "fp8_e4m3fn"] },
  };
  await serveProfiles(page, [profile]);
  await create(page);
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("An encoder comparison");
  await withSettings(page, async () => {
    const clip = page.getByRole("combobox", { name: "CLIP Encoder", exact: true });
    await expect(clip).toHaveValue("clip-exact.safetensors");
    await page.getByRole("combobox", { name: "T5 Encoder", exact: true }).click();
    await page.getByRole("option", { name: "t5-selected.safetensors", exact: true }).click();
    await page.getByRole("combobox", { name: "Weight Type", exact: true }).click();
    await page.getByRole("option", { name: "fp8_e4m3fn", exact: true }).click();
    // Choosing nested options keeps the Settings open.
    await expect(clip).toHaveValue("clip-exact.safetensors");
  });
  await pressGenerate(page);
  await expect.poll(() => state.jobs.length).toBe(1);
  expect(state.jobs[0].input.textEncoder).toBe("clip-exact.safetensors");
  expect(state.jobs[0].input.textEncoders).toEqual([
    "clip-exact.safetensors",
    "t5-selected.safetensors",
  ]);
  expect(state.jobs[0].input.weightDtype).toBe("fp8_e4m3fn");
});

test("A supported video model queues the selected Gallery soundtrack and its frame", async ({
  page,
}) => {
  const state = await fixtures(page);
  await serveProfiles(page, [
    profiles[0],
    {
      ...profiles[1],
      capabilities: { audioGuide: true },
      mediaInputs: [],
    },
  ]);
  state.gallery.push({
    id: "shore-video",
    jobId: "shore-job",
    type: "video",
    status: "done",
    url: image,
    thumbnailUrl: image,
    width: 1024,
    height: 1024,
    prompt: "Waves at Dawn",
    createdAt: stamp,
  });
  await page.goto("/videos?compose=1");
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("A wave reaches the pier");
  await finishTyping(page);
  await page.getByRole("button", { name: "Song Guide", exact: true }).click();
  await page.getByRole("button", { name: "Use Audio from Waves at Dawn", exact: true }).click();
  const frame = page.getByLabel("Guide Frame", { exact: true });
  await frame.fill("-12");
  await frame.press("Tab");
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await pressGenerate(page, "Generate Video");
  await expect.poll(() => state.jobs.length).toBe(1);
  expect(state.jobs[0].input.audioGuide).toEqual({ assetId: "shore-video", frame: -12 });
});

test("A parked ComfyUI profile asks an administrator before starting its worker", async ({
  page,
}) => {
  await fixtures(page);
  const ready = { ...profiles[0], workerIds: ["worker-a"] };
  const parked = { ...profiles[0], id: "image:parked", label: "Parked Image", workerIds: ["p"] };
  await page.route(/\/api\/models(?:\?.*)?$/, (route) =>
    route.fulfill({
      json: {
        profiles: [ready, parked],
        workers: [
          { id: "worker-a", name: "A", available: true, capabilities: ["image"] },
          {
            id: "p",
            name: "P",
            available: false,
            parked: true,
            workloads: ["image-p"],
            capabilities: ["image"],
          },
        ],
      },
    }),
  );
  await page.route("**/api/runtime", (route) =>
    route.fulfill({
      json: {
        pools: [],
        history: [],
        swaps: "automatic",
        workloads: [{ id: "image-p", label: "P", startApproval: true }],
      },
    }),
  );
  const previews: unknown[] = [];
  await page.route("**/api/runtime/preview", (route) => {
    previews.push(route.request().postDataJSON());
    return route.fulfill({
      json: {
        target: ["image-p"],
        stop: [],
        start: ["image-p"],
        keep: [],
        startApproval: true,
        signature: "fixture",
      },
    });
  });
  let applies = 0;
  await page.route("**/api/runtime/apply", (route) => {
    applies += 1;
    return route.fulfill({ status: 202, json: { id: "next", status: "running" } });
  });
  await page.route("**/api/runtime/operations/next", (route) =>
    route.fulfill({ json: { id: "next", status: "running", progress: "Starting P." } }),
  );
  await page.route(
    "**/api/runtime/operations/next",
    (route) => route.fulfill({ status: 500, json: { error: "Placement status unavailable." } }),
    { times: 1 },
  );
  await create(page);
  const picker = page.getByRole("combobox", { name: "Model", exact: true });
  await picker.click();
  const option = page.getByRole("option", { name: /Parked Image/ });
  await expect(option).toContainText("Stopped");
  await option.click();
  const confirm = page.getByRole("dialog", { name: "Switch to Parked Image" });
  await expect(confirm).toBeVisible();
  expect(applies).toBe(0);
  await confirm.getByRole("button", { name: "Switch", exact: true }).click();
  const status = page.getByRole("dialog", { name: "Couldn't Read Placement Status" });
  await expect(status.getByText("Placement status unavailable.")).toBeVisible();
  await status.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(picker).toHaveAttribute("title", /Starting: Starting P\./);
  expect(applies).toBe(1);
  expect(previews).toEqual([{ start: ["image-p"] }]);
});

test("Edit framing uses the portrait reference while Reference mode retains the custom working size", async ({
  page,
}) => {
  const state = await fixtures(page);
  const profile: Profile = {
    ...profiles[0],
    aspectPolicy: "reference",
    capabilities: { ...profiles[0].capabilities, inpaint: false },
    defaults: { ...profiles[0].defaults, referenceRole: "edit" },
  };
  await serveProfiles(page, [profile]);
  state.gallery.push({
    id: "portrait",
    jobId: "old-portrait",
    type: "image",
    status: "done",
    url: image,
    thumbnailUrl: image,
    prompt: "Portrait framing source",
    width: 800,
    height: 1200,
    createdAt: stamp,
  });
  await page.route("**/api/reference-assets/from-gallery", (route) =>
    route.fulfill({
      json: {
        asset: {
          id: "portrait-asset",
          name: "Portrait Reference",
          url: image,
          thumbnailUrl: image,
          width: 800,
          height: 1200,
        },
      },
    }),
  );
  await create(page);
  await page
    .getByRole("textbox", { name: "Prompt", exact: true })
    .fill("Use this portrait as a composition reference");
  const size = page.getByRole("button", { name: "Aspect", exact: true });
  await size.click();
  await page.getByRole("textbox", { name: "Width", exact: true }).fill("1280");
  await page.getByRole("textbox", { name: "Height", exact: true }).fill("768");
  await size.click();
  await openReferenceChoices(page);
  await page
    .getByRole("button", { name: "Use reference: Portrait Framing Source", exact: true })
    .click();
  await closeReferences(page);
  await expect(size).toHaveText("Reference · 2:3");
  await size.click();
  await expect(
    page.getByText("The reference sets the output framing to 2:3.", { exact: true }),
  ).toBeVisible();
  await size.click();
  await page
    .getByRole("radiogroup", { name: "Reference Role", exact: true })
    .getByText("Reference", { exact: true })
    .click();
  await expect(size).toHaveText("1280 × 768");
  await size.click();
  await expect(page.getByRole("textbox", { name: "Width", exact: true })).toHaveValue("1280");
  await expect(page.getByRole("textbox", { name: "Height", exact: true })).toHaveValue("768");
  await size.click();
  await pressGenerate(page);
  await expect.poll(() => state.jobs.length).toBe(1);
  expect(state.jobs[0].input).toMatchObject({
    width: 1280,
    height: 768,
    referenceRole: "reference",
    referenceAssets: [{ assetId: "portrait-asset", slot: "image" }],
  });
  expect(state.jobs[0].input.referenceDetails[0]).toMatchObject({
    width: 800,
    height: 1200,
    slot: "image",
  });
});

test("Grok video uses the source framing, keeps resolution selectable and exposes Length", async ({
  page,
}) => {
  const state = await fixtures(page);
  const defaults = { width: 1280, height: 720, resolution: "720p", duration: 8 };
  const profile: Profile = {
    ...profiles[1],
    label: "Grok Imagine Video",
    provider: "cliproxyapi",
    aspectPolicy: "reference",
    aspectPresets: [{ label: "16:9", w: 1280, h: 720 }],
    defaults,
    imageModes: { reference: { defaults } },
    capabilities: { duration: true, sound: true },
    constraints: { duration: { min: 1, max: 15 } },
    options: { resolutions: ["480p", "720p", "1080p"] },
    mediaInputs: [{ id: "start", role: "start" }],
  };
  await serveProfiles(page, [profile]);
  state.gallery.push({
    id: "source-frame",
    jobId: "source-job",
    type: "image",
    status: "done",
    url: image,
    thumbnailUrl: image,
    prompt: "Thin portrait",
    width: 480,
    height: 960,
    createdAt: stamp,
  });
  await page.route("**/api/reference-assets/from-gallery", (route) =>
    route.fulfill({
      json: {
        asset: {
          id: "asset-source-frame",
          name: "Thin Portrait",
          url: image,
          thumbnailUrl: image,
          width: 480,
          height: 960,
        },
      },
    }),
  );
  await page.goto("/videos?compose=1");
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("Animate the portrait");
  const aspect = page.getByRole("button", { name: "Aspect", exact: true });
  const resolution = page.getByRole("radiogroup", { name: "Resolution", exact: true });
  await expect(aspect).toHaveText("16:9 · 720P");
  await aspect.click();
  await resolution.getByText("1080P", { exact: true }).click();
  await aspect.click();
  await openReferenceChoices(page);
  await page.getByRole("button", { name: "Use reference: Thin Portrait", exact: true }).click();
  await closeReferences(page);
  await expect(aspect).toHaveText("Reference · 1:2 · 1080P");
  await aspect.click();
  await resolution.getByText("480P", { exact: true }).click();
  await aspect.click();
  await expect(aspect).toHaveText("Reference · 1:2 · 480P");
  await expect(page.getByRole("combobox", { name: "Length", exact: true })).toBeVisible();
  await withSettings(page, async () => {
    await expect(page.getByRole("switch", { name: "Sound", exact: true })).toBeVisible();
    await expect(page.getByLabel("Duration (Seconds)")).toHaveCount(0);
  });
  await pressGenerate(page, "Generate Video");
  await expect.poll(() => state.jobs.length).toBe(1);
  expect(state.jobs[0].input).toMatchObject({
    resolution: "480p",
    referenceAssets: [{ assetId: "asset-source-frame", slot: "start" }],
  });
});

test("A saved End-only preset restores its explicit slot without creating a Start reference", async ({
  page,
}) => {
  const state = await fixtures(page);
  const profile: Profile = {
    ...profiles[1],
    mediaInputs: [
      { id: "start", role: "start", label: "Start", required: false },
      { id: "end", role: "end", label: "End", required: false },
    ],
  };
  await serveProfiles(page, [profile]);
  state.gallery.push({
    id: "ending",
    jobId: "ending-source",
    type: "image",
    status: "done",
    url: image,
    thumbnailUrl: image,
    prompt: "Closing frame",
    width: 1024,
    height: 1024,
    createdAt: stamp,
  });
  await page.goto("/videos?compose=1");
  await page
    .getByRole("textbox", { name: "Prompt", exact: true })
    .fill("Arrive at the closing frame");
  await page.getByRole("button", { name: "Choose References", exact: true }).click();
  await showReferenceStack(page);
  await page.getByRole("button", { name: "Slot 2 · End", exact: true }).click();
  await page.getByRole("button", { name: "Use reference: Closing Frame", exact: true }).click();
  await closeReferences(page);
  await page.getByRole("button", { name: "Presets", exact: true }).click();
  await saveCurrent(page, "End Frame Only", ["References"]);
  await expect.poll(() => state.presets.length).toBe(1);
  await closePresets(page);
  expect(state.presets[0].input.referenceAssets).toEqual([
    { assetId: "asset-ending", slot: "end" },
  ]);
  await page
    .getByRole("group", { name: "Generation Actions", exact: true })
    .getByRole("button", { name: "Clear", exact: true })
    .click();
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue("");
  await page.getByRole("button", { name: "Presets", exact: true }).click();
  await loadSaved(page, "End Frame Only");
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    "Arrive at the closing frame",
  );
  await pressGenerate(page, "Generate Video");
  await expect.poll(() => state.jobs.length).toBe(1);
  expect(state.jobs[0].input.referenceAssets).toEqual([{ assetId: "asset-ending", slot: "end" }]);
  expect(state.jobs[0].input.referenceDetails).toHaveLength(1);
  expect(state.jobs[0].input.referenceDetails[0].slot).toBe("end");
});

test("LoRA presets keep their family, order, strengths and disabled entries through update and reload", async ({
  page,
}) => {
  const state = await fixtures(page);
  const original = [
    { name: "detail.safetensors", strength: 0.35, enabled: false },
    { name: "soft-style.safetensors", strength: 0.65, enabled: true },
  ];
  const lorasOnly = { parts: ["loras"], savedAt: "2026-11-01T00:00:00.000Z" };
  state.presets.push(
    {
      id: "copper",
      title: "Copper Detail",
      input: { loras: original },
      family: "test",
      ...lorasOnly,
    },
    {
      id: "other",
      title: "Other Family",
      input: { loras: original },
      family: "other",
      ...lorasOnly,
    },
  );
  await create(page);
  await page.getByRole("button", { name: "Choose LoRAs", exact: true }).click();
  await showLoraStack(page);
  // Only this family's presets with LoRAs are listed.
  await page.getByRole("combobox", { name: "Preset Name", exact: true }).click();
  await expect(page.getByRole("option", { name: "Other Family", exact: true })).toHaveCount(0);
  await page.getByRole("option", { name: "Copper Detail", exact: true }).click();
  const enabled = page.getByRole("switch", { name: "Enable Detail Slider", exact: true });
  await expect(enabled).not.toBeChecked();
  await expect(
    page.getByRole("textbox", { name: "Detail Slider Strength", exact: true }),
  ).toHaveValue("0.35");
  await enabled.check();
  await page.getByRole("textbox", { name: "Detail Slider Strength", exact: true }).fill("1.25");
  await page.getByRole("combobox", { name: "Preset Name", exact: true }).click();
  await page.getByRole("option", { name: "Update Preset", exact: true }).click();
  await expect
    .poll(() => state.presets[0].input.loras)
    .toEqual([{ ...original[0], strength: 1.25, enabled: true }, original[1]]);
  await renamePreset(page, "Copper Detail Refined");
  await expect.poll(() => state.presets[0].title).toBe("Copper Detail Refined");
  expect(state.jobs).toHaveLength(0);
  expect(state.presets[1].title).toBe("Other Family");
  await page.reload();
  await page.getByRole("button", { name: "Choose LoRAs", exact: true }).click();
  await showLoraStack(page);
  await page
    .getByRole("dialog", { name: "LoRAs", exact: true })
    .getByRole("button", { name: "Clear", exact: true })
    .click();
  await loadSaved(page, "Copper Detail Refined");
  await closeLoras(page);
  await page
    .getByRole("textbox", { name: "Prompt", exact: true })
    .fill("Reuse the refined LoRA preset");
  await pressGenerate(page);
  await expect.poll(() => state.jobs.length).toBe(1);
  expect(state.jobs[0].input.loras).toEqual([
    { ...original[0], strength: 1.25, enabled: true },
    original[1],
  ]);
});

test("Clear restores profile defaults and random seed; masked inputs load as Paint in both editors", async ({
  page,
}) => {
  const state = await fixtures(page);
  const asset = {
    id: "mask-source",
    slot: "image",
    name: "Reference",
    url: image,
    thumbnailUrl: image,
    width: 1024,
    height: 1024,
  };
  state.presets.push({
    id: "masked",
    title: "Masked Study",
    input: {
      kind: "image",
      profileId: profiles[0].id,
      prompt: "A masked copper bird",
      negative: "harsh light",
      width: 768,
      height: 768,
      steps: 37,
      cfg: 8,
      seed: "117",
      count: 1,
      loras: [{ name: "detail.safetensors", strength: 0.7, enabled: true }],
      referenceAssets: [{ assetId: asset.id, slot: asset.slot }],
      referenceDetails: [asset],
      inpaint: { assetId: asset.id, mask: image, strength: 0.6 },
      referenceRole: "reference",
    },
  });
  await create(page);
  await page.getByRole("button", { name: "Presets", exact: true }).click();
  await loadSaved(page, "Masked Study");
  await expect(page.getByRole("button", { name: "Clear Seed 117", exact: true })).toBeVisible();
  // A saved mask shows as Paint, whatever role the preset stored.
  const role = page.getByRole("radiogroup", { name: "Reference Role", exact: true });
  await expect(role.getByRole("radio", { name: "Paint", exact: true })).toBeChecked();
  await pressGenerate(page);
  await expect.poll(() => state.jobs.length).toBe(1);
  const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
  await expandComposer(page);
  // Clear also returns to the account's default profile, and Undo to the one picked.
  const profile = page.getByRole("combobox", { name: "Model", exact: true });
  await profile.click();
  await page.getByRole("option", { name: /^Image Fast\b/ }).click();
  await expect(profile).toHaveText("Image Fast");
  const actions = page.getByRole("group", { name: "Generation Actions", exact: true });
  await actions.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(prompt).toHaveValue("");
  await expect(profile).toHaveText("Image Quality");
  await actions.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(profile).toHaveText("Image Fast");
  await actions.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(profile).toHaveText("Image Quality");
  await withSettings(page, async () => {
    await expect(page.getByRole("textbox", { name: "Seed", exact: true })).toHaveValue("");
    await expect(page.getByRole("textbox", { name: "Steps", exact: true })).toHaveValue("20");
  });
  await prompt.fill("A fresh bird without inherited styling");
  await pressGenerate(page);
  await expect.poll(() => state.jobs.length).toBe(2);
  expect(state.jobs[1].input).toMatchObject({
    profileId: profiles[0].id,
    seed: "",
    steps: 20,
    cfg: 5,
    width: 1024,
    height: 1024,
    loras: [],
    referenceAssets: [],
  });
  expect(state.jobs[1].input.inpaint).toBeUndefined();
  expect(state.jobs[1].sessionId).toBe(state.jobs[0].sessionId);
});

test("LoRA trigger words toggle and published source links work in the gallery editor", async ({
  page,
}) => {
  const state = await fixtures(page);
  const sourceUrl = "https://example.test/publisher/detail?version=2";
  await page.route("**/api/loras/info", (route) =>
    route.fulfill({
      json: {
        loras: {
          "detail.safetensors": {
            title: "Detail Slider",
            families: ["test"],
            type: "slider",
            triggers: ["inkbird"],
            sourceUrl,
          },
        },
      },
    }),
  );
  state.presets.push({
    id: "trigger-study",
    title: "Trigger Study",
    input: {
      kind: "image",
      profileId: "image:test",
      prompt: "A delicate bird",
      negative: "",
      width: 1024,
      height: 1024,
      seed: "",
      count: 1,
      loras: [{ name: "detail.safetensors", strength: 0.7, enabled: true }],
      referenceAssets: [],
    },
  });
  await create(page);
  await page.getByRole("button", { name: "Presets", exact: true }).click();
  await loadSaved(page, "Trigger Study");
  await page.getByRole("button", { name: "Choose LoRAs", exact: true }).click();
  const triggers = page.getByRole("group", { name: "Detail Slider Trigger Words", exact: true });
  const inkbird = triggers.getByRole("checkbox", { name: "inkbird", exact: true });
  await expect(inkbird).toBeChecked();
  await triggers.getByText("inkbird", { exact: true }).click();
  await expect(inkbird).not.toBeChecked();
  const source = page.getByRole("link", { name: "View Source for Detail Slider", exact: true });
  await expect(source).toHaveAttribute("href", sourceUrl);
  await expect(source).toHaveAttribute("rel", "noopener noreferrer");
  expect(state.jobs).toHaveLength(0);
  await closeLoras(page);
  await pressGenerate(page);
  await expect.poll(() => state.jobs.length).toBe(1);
  // The prompt field never gets the words; the run carries the choice.
  expect(state.jobs[0].input.prompt).toBe("A delicate bird");
  expect(state.jobs[0].input.loras).toEqual([
    { name: "detail.safetensors", strength: 0.7, enabled: true, triggers: false },
  ]);
});

test("Generation actions stay in place while the prompt grows and pickers open", async ({
  page,
  isMobile,
}) => {
  const state = await fixtures(page);
  state.gallery.push({
    id: "footer-reference",
    jobId: "footer-source",
    type: "image",
    status: "done",
    url: image,
    thumbnailUrl: image,
    prompt: "A reference for the pinned generation actions",
    width: 1024,
    height: 1024,
    createdAt: stamp,
  });
  await create(page);
  const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
  await prompt.fill("Keep the actions in reach");
  const actions = page.getByRole("group", { name: "Generation Actions", exact: true });
  await expect(actions).toBeInViewport();
  const initial = await actions.boundingBox();
  if (isMobile)
    expect(initial!.y + initial!.height).toBeGreaterThan(page.viewportSize()!.height - 48);
  const long = Array.from({ length: 24 }, (_, line) => `Detail ${line + 1}`).join("\n");
  await prompt.fill(long);
  await expect(actions).toBeInViewport();
  expect(Math.abs((await actions.boundingBox())!.y - initial!.y)).toBeLessThan(1);
  await page.setViewportSize({ ...page.viewportSize()!, height: 600 });
  await expect(actions).toBeInViewport();
  expect((await actions.boundingBox())!.y + initial!.height).toBeLessThanOrEqual(600);
  await openReferenceChoices(page);
  await page
    .getByRole("button", {
      name: "Use reference: Reference",
      exact: true,
    })
    .click();
  await closeReferences(page);
  await pressGenerate(page);
  await expect.poll(() => state.jobs.length).toBe(1);
  expect(state.jobs[0].input.referenceAssets).toHaveLength(1);
  expect(state.jobs[0].input.prompt).toBe(long);
});

test("The chip composer offers supported sizes and settings, follows the output route and Clear ends Edit", async ({
  page,
}) => {
  const state = await fixtures(page);
  const still: Profile = {
    ...profiles[0],
    native: { "2k": "yes" },
    aspectPresets: [
      { label: "1:1", w: 1024, h: 1024 },
      { label: "16:9", w: 1344, h: 768 },
    ],
    constraints: {
      width: { min: 64, max: 4096, step: 64 },
      height: { min: 64, max: 4096, step: 64 },
    },
    capabilities: { ...profiles[0].capabilities, variations: true },
  };
  const motion: Profile = {
    ...profiles[1],
    capabilities: { ...profiles[1].capabilities, duration: true },
    constraints: { duration: { min: 1, max: 10, step: 1 } },
  };
  await serveProfiles(page, [still, motion]);
  state.gallery.push({
    id: "source",
    jobId: "source-job",
    type: "image",
    status: "done",
    url: image,
    thumbnailUrl: image,
    prompt: "A copper bird",
    width: 1024,
    height: 1024,
    createdAt: stamp,
    settings: { profileId: still.id },
  });
  await page.goto("/images");
  await page
    .getByRole("button", { name: "Open image: Copper Bird", exact: true })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  await page.getByRole("menuitem", { name: "Edit in Composer", exact: true }).click();
  const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
  // Edit opens the composer on the staged draft.
  await expect(page.getByRole("button", { name: "Edit Image", exact: true })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Model", exact: true })).toBeVisible();
  await page
    .getByRole("group", { name: "Generation Actions", exact: true })
    .getByRole("button", { name: "Clear", exact: true })
    .click();
  // Clear turns into Undo, which brings the whole staged draft back.
  await page
    .getByRole("group", { name: "Generation Actions", exact: true })
    .getByRole("button", { name: "Undo", exact: true })
    .click();
  await expect(page.getByRole("button", { name: "Edit Image", exact: true })).toBeVisible();
  await page
    .getByRole("group", { name: "Generation Actions", exact: true })
    .getByRole("button", { name: "Clear", exact: true })
    .click();
  await prompt.fill("A wide copper horizon");
  const aspect = page.getByRole("button", { name: "Aspect", exact: true });
  await aspect.click();
  const resolution = page.getByRole("radiogroup", { name: "Resolution", exact: true });
  await expect(resolution.getByRole("radio", { name: "1K", exact: true })).toBeChecked();
  await expect(resolution.getByRole("radio").last()).toHaveAccessibleName("Custom");
  await expect(resolution.getByRole("radio", { name: "4K", exact: true })).toHaveCount(0);
  await resolution.locator("label").filter({ hasText: "2K" }).click();
  await page.getByRole("button", { name: "16:9 2048 × 1152", exact: true }).click();
  await aspect.click();
  await expect(aspect).toHaveText("16:9 · 2K");
  await page.getByRole("combobox", { name: "Count", exact: true }).click();
  await page.getByRole("option", { name: "2 Images", exact: true }).click();
  await pressGenerate(page, "Generate Images");
  await expect.poll(() => state.jobs.length).toBe(1);
  expect(state.jobs[0].input).toMatchObject({
    operation: "image",
    width: 2048,
    height: 1152,
    count: 2,
    tiledDecode: true,
    referenceAssets: [],
  });
  expect(state.jobs[0].input.parentJobId).toBeUndefined();
  await expandComposer(page);
  await page
    .getByRole("radiogroup", { name: "Generation Output", exact: true })
    .locator("label")
    .filter({ hasText: "Video" })
    .click();
  await expect(page).toHaveURL(/\/videos/);
  await expect(page.getByRole("combobox", { name: "Model", exact: true })).toHaveText(
    "Motion Quality",
  );
  await expect(page.getByRole("combobox", { name: "Count", exact: true })).toHaveCount(0);
  // Length sits on the rail; Settings shows the same value.
  await page.getByRole("combobox", { name: "Length", exact: true }).click();
  await page.getByRole("option", { name: "8s", exact: true }).click();
  await withSettings(page, async () => {
    await expect(
      page.getByRole("textbox", { name: "Duration (Seconds)", exact: true }),
    ).toHaveValue("8");
    await expect(page.getByRole("textbox", { name: "Frames", exact: true })).toHaveCount(0);
  });
});

test("References, masking, settings and runtime presets remain editable", async ({ page }) => {
  const state = await fixtures(page);
  await create(page);
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("An amber bird");
  const upload = page.waitForEvent("filechooser");
  await openReferenceChoices(page);
  await showUploads(page);
  await page.getByRole("button", { name: "Upload Reference", exact: true }).click();
  await (
    await upload
  ).setFiles({ name: "reference.png", mimeType: "image/png", buffer: Buffer.from("fixture") });
  // Placing the upload can return phones to the stack by itself.
  await expect(page.getByRole("img", { name: "Reference 1", exact: true }).first()).toBeVisible();
  await closeReferences(page);
  await expect(page.getByRole("dialog", { name: "References", exact: true })).toBeHidden();
  await expect(page.getByRole("img", { name: "Reference 1", exact: true })).toBeVisible();
  await page
    .getByRole("radiogroup", { name: "Reference Role", exact: true })
    .getByText("Paint", { exact: true })
    .click();
  await expect(page.getByRole("dialog", { name: "Paint the Area to Edit" })).toBeVisible();
  await page.locator("canvas").click({ position: { x: 40, y: 40 } });
  await page.getByRole("button", { name: "Use Mask", exact: true }).click();
  await page.getByRole("button", { name: "Edit Mask", exact: true }).click();
  const canvas = page.locator("canvas");
  const painted = () =>
    canvas.evaluate((canvas: HTMLCanvasElement) => {
      const pixels = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
      let total = 0;
      for (let index = 3; index < pixels.length; index += 4) if (pixels[index]) total++;
      return total;
    });
  await expect.poll(painted).toBeGreaterThan(0);
  const beforeErase = await painted();
  await page.getByText("Erase", { exact: true }).click();
  await canvas.click({ position: { x: 40, y: 40 } });
  await expect.poll(painted).toBeLessThan(beforeErase);
  const erased = await painted();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(painted).toBe(beforeErase);
  await page.getByRole("button", { name: "Redo", exact: true }).click();
  await expect.poll(painted).toBe(erased);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await page.getByRole("button", { name: "Use Mask", exact: true }).click();

  await withSettings(page, async () => {
    await page.getByRole("textbox", { name: "Seed", exact: true }).fill("42");
  });
  await page.getByRole("button", { name: "Presets", exact: true }).click();
  await saveCurrent(page, "Bird Study");
  await expect.poll(() => state.presets.length).toBe(1);
  expect(state.presets[0].input.seed).toBe("42");
  expect(state.presets[0].input.inpaint.mask).toMatch(/^data:image\/png/);
  expect(state.presets[0].input.inpaint.feather).toBe(0.4);
  await closePresets(page);
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("An updated amber bird");
  await openPresets(page);
  await page.getByRole("combobox", { name: "Preset Name", exact: true }).click();
  await page.getByRole("option", { name: "Update Preset", exact: true }).click();
  await expect.poll(() => state.presets[0].input.prompt).toBe("An updated amber bird");
  await renamePreset(page, "Updated Bird Study");
  await expect.poll(() => state.presets[0].title).toBe("Updated Bird Study");
  expect(state.presets[0].input.prompt).toBe("An updated amber bird");
  expect(state.presets).toHaveLength(1);
});

test("A preset of some parts holds and loads only those, leaving the rest of the draft", async ({
  page,
}) => {
  const state = await fixtures(page);
  await create(page);
  const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
  const seed = page.getByRole("textbox", { name: "Seed", exact: true });
  await prompt.fill("A copper heron");
  await withSettings(page, () => seed.fill("42"));
  await page.getByRole("button", { name: "Presets", exact: true }).click();
  await saveCurrent(page, "Heron Prompt", ["Negative", "Model & Settings", "Size", "LoRAs"]);
  await expect.poll(() => state.presets.length).toBe(1);
  expect(state.presets[0].parts).toEqual(["prompt"]);
  expect(Object.keys(state.presets[0].input)).toEqual(["prompt"]);
  await closePresets(page);
  await prompt.fill("A grey owl");
  await withSettings(page, () => seed.fill("7"));
  await openPresets(page);
  // Choosing the edited preset again restores what it holds, asking first.
  await page.getByRole("combobox", { name: "Preset Name", exact: true }).click();
  await page.getByRole("option", { name: "Heron Prompt", exact: true }).click();
  await expect(
    page.getByText("Replace the current prompt with this preset? The rest stays as it is.", {
      exact: true,
    }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Replace", exact: true }).click();
  await expect(prompt).toHaveValue("A copper heron");
  await withSettings(page, () => expect(seed).toHaveValue("7"));
});

test("A model and settings preset can be saved without a prompt", async ({ page }) => {
  const state = await fixtures(page);
  await create(page);
  await openPresets(page);
  await saveCurrent(page, "Model Settings", ["Prompt", "Negative", "Size", "LoRAs"]);
  await expect.poll(() => state.presets.length).toBe(1);
  expect(state.presets[0].parts).toEqual(["settings"]);
  expect(state.presets[0].input.profileId).toBe(profiles[0].id);
  expect(state.presets[0].input.prompt).toBeUndefined();
});

test("Generation controls preserve the draft and return keyboard focus with reduced motion", async ({
  page,
}, testInfo) => {
  await fixtures(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  if (testInfo.project.use.isMobile) await expandComposer(page);
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("Keep this direction");
  if (!testInfo.project.use.isMobile) await expandComposer(page);
  const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
  await expect(prompt).toHaveValue("Keep this direction");
  await prompt.fill("Keep this direction, in soft daylight");
  await prompt.press("Escape");
  if (testInfo.project.use.isMobile)
    await expect(page.getByRole("dialog", { name: "Generate", exact: true })).toBeHidden();
  const controls = page.getByRole("textbox", { name: "Prompt", exact: true });
  await expect(controls).toBeFocused();
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    "Keep this direction, in soft daylight",
  );
  await controls.press("Enter");
  await expect(page.getByRole("combobox", { name: "Model", exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    "Keep this direction, in soft daylight",
  );
});

test("Typing straight after clicking the collapsed prompt keeps every keystroke", async ({
  page,
}, testInfo) => {
  // Phones open the Generate sheet, whose prompt waits for a tap to raise the keyboard.
  test.skip(!!testInfo.project.use.isMobile, "Desktop only");
  await fixtures(page);
  await page.goto("/");
  await page.locator("[data-composer-prompt]").click();
  await page.keyboard.type("abc", { delay: 0 });
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue("abc");
});

test("Clicking out of the open composer closes it without opening what lies under it", async ({
  page,
}, testInfo) => {
  test.skip(!!testInfo.project.use.isMobile, "Desktop only");
  const state = await fixtures(page);
  state.gallery.push({
    id: "under",
    jobId: "job-under",
    type: "image",
    status: "done",
    url: "/test-media/image.png",
    prompt: "A quiet harbour",
    width: 1024,
    height: 1024,
    createdAt: new Date().toISOString(),
  });
  await page.goto("/");
  await page.locator("[data-composer-prompt]").click();
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("A lantern in fog");
  await page.getByRole("button", { name: "Open image: Quiet Harbour", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Generation", exact: true })).toBeHidden();
  // The next click works as usual.
  await page.getByRole("button", { name: "Open image: Quiet Harbour", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Generation", exact: true })).toBeVisible();
});

test("Phone prompt tools copy and clear in place. Desktop leaves them to the browser", async ({
  page,
}, testInfo) => {
  await fixtures(page);
  await page.addInitScript(() => {
    document.execCommand = (command: string) => {
      const selected = document.activeElement as HTMLTextAreaElement;
      if (command !== "copy" || selected?.tagName !== "TEXTAREA") return false;
      (window as any).copied = selected.value;
      return true;
    };
  });
  await page.goto("/");
  const phone = testInfo.project.use.isMobile;
  const scrollY = await page.evaluate(() => window.scrollY);
  const dock = await page.locator("[data-composer-dock]").boundingBox();
  await page.locator("[data-composer-prompt]").click();
  const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
  const generate = page.getByRole("dialog", { name: "Generate", exact: true });
  if (phone) {
    // The Generate sheet opens without the keyboard, which waits for a tap on the text.
    await expect(generate).toBeVisible();
    await expect(prompt).not.toBeFocused();
    await prompt.click();
    await expect(prompt).toBeFocused();
  }
  await prompt.fill("A lantern in fog");
  const button = (name: string) =>
    phone
      ? page
          .getByRole("group", { name: "Prompt Tools", exact: true })
          .getByRole("button", { name, exact: true })
      : page.getByRole("button", { name, exact: true });
  if (!phone) {
    const menu = await promptMenu(page, "Prompt");
    await expect(menu.getByRole("menuitem", { name: "Copy", exact: true })).toHaveCount(0);
    await expect(menu.getByRole("menuitem", { name: "Clear", exact: true })).toHaveCount(0);
    await expect(button("Copy")).toHaveCount(0);
    return;
  }
  const edit = (name: string) => button(name).click();
  await edit("Copy");
  await expect.poll(() => page.evaluate(() => (window as any).copied)).toBe("A lantern in fog");
  await edit("Clear");
  await expect(prompt).toHaveValue("");
  await edit("Undo");
  await expect(prompt).toHaveValue("A lantern in fog");
  await edit("Clear");
  await prompt.fill("A");
  await expect(button("Clear")).toBeVisible();
  await expect(button("Undo")).toHaveCount(0);
  // Inline fields keep the Generate sheet's draft, with no second editor.
  await expect(page.getByRole("dialog", { name: "Prompt", exact: true })).toHaveCount(0);
  await prompt.fill("A lantern in fog");
  // A tap on the text, rather than the fill's focus, starts the sheet's typing layout.
  await prompt.blur();
  await prompt.click();
  await prompt.evaluate((text: HTMLTextAreaElement) =>
    text.setSelectionRange(text.value.length, text.value.length),
  );
  await page.keyboard.type(" at dusk");
  await expect(prompt).toHaveValue("A lantern in fog at dusk");
  // Typing shows the text and the action bar with its tools and Done, which returns to the sheet.
  await expect(generate.getByRole("group", { name: "Prompt Tools", exact: true })).toBeVisible();
  await expect(generate.locator("[data-text-editor]", { has: prompt })).toBeVisible();
  const actions = generate.getByRole("group", { name: "Generation Actions", exact: true });
  await actions.getByRole("button", { name: "Done", exact: true }).click();
  await expect(prompt).not.toBeFocused();
  await expect(actions.getByRole("button", { name: "Generate Image", exact: true })).toBeVisible();
  // Closing returns the page and its dock where they were.
  if (testInfo.project.use.browserName === "chromium") {
    const heading = generate.getByRole("heading", { name: "Generate", exact: true });
    await heading.click({ trial: true });
    const box = (await heading.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const touch = await page.context().newCDPSession(page);
    await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    for (const offset of [40, 80, 125])
      await touch.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x, y: y + offset }],
      });
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await touch.detach();
  } else {
    await generate.getByRole("button", { name: "Close Generate", exact: true }).click();
  }
  await expect(generate).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(scrollY);
  await expect.poll(() => page.locator("[data-composer-dock]").boundingBox()).toEqual(dock);
  await page.locator("[data-composer-prompt]").click();
  await expect(generate.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    "A lantern in fog at dusk",
  );
});

test("Image presets draw at the chosen resolution within profile constraints", async ({ page }) => {
  const state = await fixtures(page);
  const profile = {
    ...profiles[0],
    aspectPresets: [
      { label: "Square", w: 1024, h: 1024 },
      { label: "Portrait", w: 768, h: 1024 },
      { label: "Landscape", w: 1536, h: 1024 },
    ],
    constraints: {
      width: { min: 512, max: 2048, step: 64 },
      height: { min: 512, max: 2048, step: 64 },
    },
  };
  await serveProfiles(page, [profile]);
  await create(page);
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("A wide landscape");
  const aspect = page.getByRole("button", { name: "Aspect", exact: true });
  await expect(aspect).toHaveText("Portrait · 1K");
  await aspect.click();
  // The profile's default size opens on its presets; Custom holds only Width and Height.
  const resolution = page.getByRole("radiogroup", { name: "Resolution", exact: true });
  const width = page.getByRole("textbox", { name: "Width", exact: true });
  const sizes = page.getByRole("group", { name: "Aspect Presets", exact: true });
  await expect(resolution.getByRole("radio", { name: "Presets", exact: true })).toBeChecked();
  await expect(width).toBeHidden();
  await resolution.locator("label").filter({ hasText: "Custom" }).click();
  await expect(width).toHaveValue("768");
  await expect(sizes).toBeHidden();
  await width.fill("1216");
  await aspect.click();
  const actions = page.getByRole("group", { name: "Generation Actions", exact: true });
  await actions.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(aspect).toHaveText("Portrait · 1K");
  await aspect.click();
  await expect(resolution.getByRole("radio", { name: "Presets", exact: true })).toBeChecked();
  await expect(sizes.getByRole("button", { name: /Portrait/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.keyboard.press("Escape");
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("A wide landscape");
  await aspect.click();
  // 1K is this profile's own tier, so its preset keeps the profile's own size.
  await sizes.getByRole("button", { name: "Landscape 1536 × 1024", exact: true }).click();
  await expect(width).toBeHidden();
  await expect(resolution.getByRole("radio", { name: "1K", exact: true })).toHaveCount(0);
  await expect(resolution.getByRole("radio", { name: "2K", exact: true })).toHaveCount(0);
  await expect(resolution.getByRole("radio", { name: "4K", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(aspect).toHaveText("Landscape · 1K");
  await pressGenerate(page);
  await expect.poll(() => state.jobs.length).toBe(1);
  expect(state.jobs[0].input).toMatchObject({
    width: 1536,
    height: 1024,
    resolutionTier: "1K",
  });
});

test("Images and Videos retain independent prompts and settings", async ({ page }, testInfo) => {
  await fixtures(page);
  await create(page);
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("Image draft");
  const negative = page.getByRole("textbox", { name: "Negative Prompt", exact: true });
  const seed = page.getByRole("textbox", { name: "Seed", exact: true });
  await negative.fill("Image exclusions");
  await withSettings(page, () => seed.fill("777"));
  // A set seed shows on the options bar.
  await expect(page.getByRole("button", { name: "Clear Seed 777", exact: true })).toBeVisible();
  // Escape closes the composer; a click outside it would only close it.
  await page.keyboard.press("Escape");
  if (testInfo.project.use.isMobile)
    await expect(page.getByRole("dialog", { name: "Generate", exact: true })).toBeHidden();
  await page.getByRole("link", { name: "Videos", exact: true }).first().click();
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("Video draft");
  await page.getByRole("link", { name: "Images", exact: true }).first().click();
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    "Image draft",
  );
  await expandComposer(page);
  await expect(negative).toHaveValue("Image exclusions");
  await withSettings(page, () => expect(seed).toHaveValue("777"));
  // Escape closes the composer; a click outside it would only close it.
  await page.keyboard.press("Escape");
  if (testInfo.project.use.isMobile)
    await expect(page.getByRole("dialog", { name: "Generate", exact: true })).toBeHidden();
  await page.getByRole("link", { name: "Videos", exact: true }).first().click();
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    "Video draft",
  );
});

test("The composer's draft survives a reload", async ({ page }, testInfo) => {
  await fixtures(page);
  await page.goto("/images");
  if (testInfo.project.use.isMobile) await expandComposer(page);
  const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
  await prompt.fill("A copper bird at dusk");
  await page.reload();
  await expect(prompt).toHaveValue("A copper bird at dusk");
});

test("The phone Generate sheet fits the screen and keeps its action bar above the keyboard", async ({
  page,
}, testInfo) => {
  test.skip(!testInfo.project.use.isMobile, "Phones only");
  const state = await fixtures(page);
  await page.goto("/images");
  await page.locator("[data-composer-prompt]").click();
  const sheet = page.getByRole("dialog", { name: "Generate", exact: true });
  const prompt = sheet.getByRole("textbox", { name: "Prompt", exact: true });
  const generate = sheet.getByRole("button", { name: "Generate Image", exact: true });
  const done = sheet.getByRole("button", { name: "Done", exact: true });
  // Opening the sheet leaves the keyboard down until the prompt is tapped.
  await expect(prompt).not.toBeFocused();
  await prompt.click();
  await expect(prompt).toBeFocused();
  await prompt.fill("A copper fox in a misty forest at dawn, cinematic light, ".repeat(20));
  // Only the prompt's own text scrolls, and the bar with Done sits at the bottom of the screen.
  const scrolls = () =>
    sheet.evaluate((root) =>
      [root, ...root.querySelectorAll<HTMLElement>("*")].some(
        (element) =>
          element.tagName !== "TEXTAREA" &&
          ["auto", "scroll"].includes(getComputedStyle(element).overflowY) &&
          element.scrollHeight > element.clientHeight,
      ),
    );
  const barBottom = async () => {
    const box = (await done.boundingBox())!;
    return box.y + box.height;
  };
  for (const [width, height] of [
    [375, 667],
    [390, 844],
    [430, 932],
  ]) {
    await page.setViewportSize({ width, height });
    await expect.poll(scrolls).toBe(false);
    await expect.poll(barBottom).toBeGreaterThan(height - 40);
  }
  // The keyboard shortens the visual viewport and lifts the bar above it.
  await page.evaluate(() => {
    const height = window.innerHeight - 300;
    Object.defineProperty(window.visualViewport, "height", {
      get: () => height,
      configurable: true,
    });
    window.visualViewport!.dispatchEvent(new Event("resize"));
  });
  await expect.poll(barBottom).toBeLessThanOrEqual(932 - 300);
  await expect.poll(scrolls).toBe(false);
  // iOS also scrolls the page to the text: the sheet moves down with the visible viewport and the
  // bar still ends at its bottom, neither behind the keyboard nor short of it.
  const scrollTo = (offset: number) =>
    page.evaluate((offset) => {
      Object.defineProperty(window.visualViewport, "offsetTop", {
        get: () => offset,
        configurable: true,
      });
      window.visualViewport!.dispatchEvent(new Event("scroll"));
    }, offset);
  await scrollTo(100);
  await expect.poll(barBottom).toBeLessThanOrEqual(100 + 932 - 300);
  await expect.poll(barBottom).toBeGreaterThan(100 + 932 - 300 - 60);
  // The page never shows above the moved sheet: its backdrop there is the page's solid surface.
  const above = () =>
    page.evaluate(() => {
      const hit = document.elementFromPoint(5, 50);
      return hit?.closest(".mantine-Drawer-root") &&
        getComputedStyle(hit).backgroundColor === getComputedStyle(document.body).backgroundColor
        ? "covered"
        : hit?.className;
    });
  await expect.poll(above).toBe("covered");
  await scrollTo(0);
  // Typing keeps the whole screen while a browser's toolbar folds away above the keyboard; only
  // the keyboard dropping (Android's Back) ends it, letting the text go.
  const typing = sheet.locator("[data-typing]");
  const visible = async (lower: number) =>
    page.evaluate((lower) => {
      const height = window.innerHeight - lower;
      Object.defineProperty(window.visualViewport, "height", {
        get: () => height,
        configurable: true,
      });
      window.visualViewport!.dispatchEvent(new Event("resize"));
    }, lower);
  await expect(typing).toHaveCount(1);
  await visible(170);
  await expect(typing).toHaveCount(1);
  await visible(0);
  await expect(typing).toHaveCount(0);
  await expect(prompt).not.toBeFocused();
  await prompt.click();
  await visible(300);
  // Done returns to the sheet, whose bar ends with Generate.
  await done.click();
  await generate.click();
  await expect.poll(() => state.jobs.length).toBe(1);
  expect(state.jobs[0].input.prompt).toContain("A copper fox");
  await expect(sheet).toBeHidden();
});

test("Typing in either prompt in the phone Generate sheet gives it the screen above its tools and Done", async ({
  page,
}, testInfo) => {
  test.skip(!testInfo.project.use.isMobile, "Phones only");
  await fixtures(page);
  await page.goto("/images");
  await page.locator("[data-composer-prompt]").click();
  const sheet = page.getByRole("dialog", { name: "Generate", exact: true });
  const prompt = sheet.getByRole("textbox", { name: "Prompt", exact: true });
  const negative = sheet.getByRole("textbox", { name: "Negative Prompt", exact: true });
  const bar = sheet.getByRole("group", { name: "Generation Actions", exact: true });
  const tools = sheet.getByRole("group", { name: "Prompt Tools", exact: true });
  const negativeTools = sheet.getByRole("group", { name: "Negative Prompt Tools", exact: true });
  const output = sheet.getByRole("radiogroup", { name: "Generation Output", exact: true });
  const bottom = async () => {
    const box = (await bar.boundingBox())!;
    return Math.round(box.y + box.height);
  };
  // At rest the text keeps only its AI menu, and the bar holds the output and Generate.
  await expect(page.locator("[data-composer-dock]")).toBeHidden();
  await expect.poll(bottom).toBeLessThanOrEqual(page.viewportSize()!.height);
  const resting = await bottom();
  await expect(output).toBeVisible();
  await expect(negative).toBeVisible();
  await expect(tools).toHaveCount(0);
  await expect(negativeTools).toHaveCount(0);
  await expect(sheet.getByRole("button", { name: /^AI for (Negative )?Prompt$/ })).toHaveCount(2);
  // The menu opens from the text's corner and leaves the keyboard down.
  await sheet.getByRole("button", { name: "AI for Prompt", exact: true }).first().click();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await expect(prompt).not.toBeFocused();
  await expect(sheet.locator("[data-typing]")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(sheet).toBeVisible();
  await prompt.click();
  await prompt.fill("A copper fox in a misty forest at dawn, cinematic light, ".repeat(20));
  // Typing puts AI, Copy and Clear in the bar as icons, then Done, in place of the output, Clear
  // and Generate. The Prompt heading stays in reach, and the text ends above the bar.
  await expect(bar.getByRole("group", { name: "Prompt Tools", exact: true })).toBeVisible();
  await expect
    .poll(() =>
      tools
        .getByRole("button")
        .evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label"))),
    )
    .toEqual(["AI for Prompt", "Copy", "Clear"]);
  await expect(output).toBeHidden();
  await expect(bar.getByRole("button", { name: "Generate Image", exact: true })).toBeHidden();
  const done = bar.getByRole("button", { name: "Done", exact: true });
  await expect(done).toBeVisible();
  await expect.poll(async () => Math.abs((await bottom()) - resting)).toBeLessThanOrEqual(2);
  await expect(sheet.getByRole("button", { name: "Close Prompt", exact: true })).toBeVisible();
  await prompt.evaluate((text) => (text.scrollTop = text.scrollHeight));
  const text = (await prompt.boundingBox())!;
  expect(text.y + text.height).toBeLessThanOrEqual((await tools.boundingBox())!.y + 1);
  // Changed text resets to what it was on focus; unchanged, Clear empties it.
  await prompt.blur();
  await prompt.click();
  await prompt.fill("A copper fox");
  await prompt.blur();
  await prompt.click();
  await page.keyboard.type(" at dusk");
  await tools.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(prompt).toHaveValue("A copper fox");
  await tools.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(prompt).toHaveValue("A copper fox at dusk");
  await prompt.fill("A copper fox");
  await tools.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(prompt).toHaveValue("");
  await tools.getByRole("button", { name: "Undo", exact: true }).click();
  // Done returns to the sheet with the draft and its header.
  await done.click();
  await expect(prompt).not.toBeFocused();
  await expect(prompt).toHaveValue("A copper fox");
  await expect(output).toBeVisible();
  await expect(done).toBeHidden();
  await expect(tools).toHaveCount(0);
  const close = sheet.getByRole("button", { name: "Close Generate", exact: true });
  await expect(close).toBeInViewport({ ratio: 1 });
  await negative.click();
  await negative.fill("Blurry feathers");
  await expect(
    sheet.getByRole("button", { name: "Close Negative Prompt", exact: true }),
  ).toBeVisible();
  await expect(prompt).toBeHidden();
  // The negative prompt's bar matches the prompt's.
  await expect
    .poll(() =>
      negativeTools
        .getByRole("button")
        .evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label"))),
    )
    .toEqual(["AI for Negative Prompt", "Copy", "Clear"]);
  await done.click();
  await expect(negative).not.toBeFocused();
  await expect(negative).toHaveValue("Blurry feathers");
  await expect(prompt).toBeVisible();
  await expect(prompt).toHaveValue("A copper fox");
  // Escape closes the sheet while typing too.
  await prompt.click();
  await expect(prompt).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
});

test("A phone prompt's AI menu lets the keyboard go and fits above it", async ({
  page,
}, testInfo) => {
  test.skip(!testInfo.project.use.isMobile, "Phones only");
  await fixtures(page);
  await page.goto("/images");
  await page.locator("[data-composer-prompt]").click();
  const sheet = page.getByRole("dialog", { name: "Generate", exact: true });
  const prompt = sheet.getByRole("textbox", { name: "Prompt", exact: true });
  await prompt.click();
  await prompt.fill("A bird");
  // The keyboard covers the bottom 300 px.
  const visible = await page.evaluate(() => {
    const height = window.innerHeight - 300;
    Object.defineProperty(window.visualViewport, "height", {
      get: () => height,
      configurable: true,
    });
    window.visualViewport!.dispatchEvent(new Event("resize"));
    return height;
  });
  const menu = await promptMenu(sheet, "Prompt");
  await expect(menu).toBeVisible();
  // A menu from the bar, not a full-screen sheet, within the room above the keyboard; the text
  // lets the keyboard go while it is open.
  await expect(prompt).not.toBeFocused();
  await expect
    .poll(async () => {
      const box = (await menu.boundingBox())!;
      return box.y >= 0 && box.y + box.height <= visible && box.width < 390;
    })
    .toBe(true);
  await openTemplateGroup(menu, "General");
  await menu.getByRole("menuitem", { name: "Improve Prompt", exact: true }).click();
  await expect(menu).toBeHidden();
  await expect(prompt).toHaveValue("A cinematic amber bird");
  await expect(prompt).toBeFocused();
  // Escape closes only the menu, and the text takes focus back.
  await promptMenu(sheet, "Prompt");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(sheet).toBeVisible();
  await expect(prompt).toBeFocused();
});

test("Composer popups on a tablet open with the keyboard down", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.use.isMobile, "Touch screens only");
  await fixtures(page);
  await page.setViewportSize({ width: 1180, height: 820 });
  await page.goto("/images");
  await page.locator("[data-composer-prompt]").click();
  const generate = page.getByRole("region", { name: "Generate", exact: true });
  await generate.getByRole("button", { name: "Choose LoRAs", exact: true }).click();
  const search = page.getByRole("textbox", { name: "Search LoRAs", exact: true });
  await expect(search).toBeVisible();
  await expect(search).not.toBeFocused();
  await page.keyboard.press("Escape");
  await generate.getByRole("combobox", { name: "Model", exact: true }).click();
  await expect(page.getByRole("listbox")).toBeVisible();
  await expect(page.locator("[data-popup] input[type=text]:focus")).toHaveCount(0);
});

test("Profile search waits for a touch and preserves typing and selection", async ({
  page,
}, testInfo) => {
  test.skip(!testInfo.project.use.isMobile, "Touch search focus");
  await fixtures(page);
  await create(page);
  await page.evaluate(() => {
    document.addEventListener("focusin", (event) => {
      if ((event.target as Element).matches("[aria-label='Search Model']"))
        document.documentElement.dataset.profileSearchFocused = "true";
    });
  });
  const picker = page.getByRole("combobox", { name: "Model", exact: true });
  await picker.tap();
  const search = page.getByRole("textbox", { name: "Search Model", exact: true });
  await expect(search).toBeVisible();
  await expect(page.locator("html")).not.toHaveAttribute("data-profile-search-focused");
  await search.tap();
  await search.fill("No Such Profile");
  await expect(page.getByText("No matches.", { exact: true })).toBeVisible();
  await search.fill("Image Quality");
  await expect(search).toBeFocused();
  const option = page.getByRole("option", { name: /Image Quality/ });
  await expect(option).toBeVisible();
  await option.tap();
  await expect(picker).toHaveAttribute("aria-expanded", "false");
  await picker.tap();
  await expect(search).toHaveValue("");
});

test("A tablet keeps the open composer's prompt above the keyboard and the header", async ({
  page,
}, testInfo) => {
  test.skip(!testInfo.project.use.isMobile, "Touch screens only");
  await fixtures(page);
  // A phone held sideways types in the Generate sheet; a tablet types in the floating composer.
  await page.setViewportSize({ width: 1180, height: 820 });
  await page.goto("/images");
  await page.locator("[data-composer-prompt]").click();
  const prompt = page.locator("[data-expanded-prompt]");
  await expect(prompt).toBeFocused();
  await page.evaluate(() => {
    const height = window.innerHeight - 450;
    Object.defineProperty(window.visualViewport, "height", {
      get: () => height,
      configurable: true,
    });
    window.visualViewport!.dispatchEvent(new Event("resize"));
  });
  // The prompt sits in the room above the keyboard, drawn over the header it reaches.
  await expect
    .poll(() =>
      prompt.evaluate((element) => {
        const { top, bottom, left } = element.getBoundingClientRect();
        const shown = element.contains(document.elementFromPoint(left + 24, top + 12));
        return shown && top >= 0 && bottom <= 370;
      }),
    )
    .toBe(true);
});

test("A model with its own resolutions offers them with its aspects in the size chip", async ({
  page,
}) => {
  await fixtures(page);
  const presets = [
    {
      label: "16:9",
      w: 1280,
      h: 720,
      sizes: { "1k": { w: 1280, h: 720 }, "2k": { w: 2816, h: 1584 } },
    },
    {
      label: "1:1",
      w: 1024,
      h: 1024,
      sizes: { "1k": { w: 1024, h: 1024 }, "2k": { w: 2048, h: 2048 } },
    },
    {
      label: "3:4",
      w: 864,
      h: 1152,
      sizes: { "1k": { w: 864, h: 1152 }, "2k": { w: 1728, h: 2304 } },
    },
  ];
  await serveProfiles(page, [
    {
      ...profiles[0],
      options: { ...profiles[0].options, resolutions: ["1k", "2k"] },
      aspectPresets: presets,
    },
    ...profiles.slice(1),
  ]);
  await create(page);
  const aspect = page.getByRole("button", { name: "Aspect", exact: true });
  await expect(aspect).toHaveText("3:4 · 1K");
  await aspect.click();
  await expect(page.getByRole("radiogroup", { name: "Resolution", exact: true })).toBeVisible();
  // Each aspect shows the size the model draws at the chosen resolution, in the standard order.
  const sizes = page.getByRole("group", { name: "Aspect Presets", exact: true });
  await expect(sizes.getByRole("button").first()).toHaveAccessibleName("1:1 1024 × 1024");
  await expect(sizes.getByRole("button").last()).toHaveAccessibleName("16:9 1280 × 720");
  await page.getByText("2K", { exact: true }).click();
  await page.getByRole("button", { name: "16:9 2816 × 1584", exact: true }).click();
  await expect(aspect).toHaveText("16:9 · 2K");
});

test("A default that gave way to the other side says so on queuing", async ({ page }) => {
  const state = await fixtures(page);
  const note = "No local image model is running, so this runs in the cloud.";
  await page.route(/\/api\/models(?:\?.*)?$/, (route) =>
    route.fulfill({
      json: { profiles, defaults: { imageModel: profiles[0].id }, defaultNotes: { image: note } },
    }),
  );
  await create(page);
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("A quiet harbour");
  await pressGenerate(page);
  await expect.poll(() => state.jobs.length).toBe(1);
  await expect(page.getByRole("alert").filter({ hasText: note })).toBeVisible();
});

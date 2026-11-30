import { expect, test } from "@playwright/test";

import type { UpscaleEngine, UpscaleRequest } from "../../shared/upscale";
import { fixtures, image, stamp, upscaleCapabilities, viewerAction } from "./fixtures";

const source = {
  id: "upscale-source",
  jobId: "source-job",
  url: image,
  thumbnailUrl: image,
  type: "image",
  status: "done",
  prompt: "Upscale Study",
  width: 1024,
  height: 1024,
  createdAt: stamp,
  settings: {
    model: "source.safetensors",
    textEncoder: "encoder.safetensors",
    vae: "vae.safetensors",
  },
};

test("Upscale's menu sets quality and Face Detail like Animate's settings and runs with them", async ({
  page,
}) => {
  const state = await fixtures(page);
  state.gallery.push({ ...source });
  await page.route("**/api/upscale/status*", (route) =>
    route.fulfill({ json: { ...upscaleCapabilities, engines: ["seedvr2"] } }),
  );
  const submitted: UpscaleRequest[] = [];
  await page.route("**/api/upscale", (route) => {
    submitted.push(route.request().postDataJSON());
    return route.fulfill({
      json: { ok: true, jobId: `upscale-${submitted.length}`, revision: 1, plan: {} },
    });
  });
  await page.goto("/images");
  await page.getByRole("button", { name: "Open image: Upscale Study", exact: true }).click();
  await viewerAction(page, "Upscale");
  await expect(page.getByRole("menuitemradio", { name: "SeedVR2", exact: true })).toBeDisabled();
  // Quality is Balanced until another is chosen.
  const quality = page.getByRole("radiogroup", { name: "Upscale Quality", exact: true });
  await expect(quality.getByRole("radio", { name: "Balanced", exact: true })).toBeChecked();
  // The run, last in Upscale's menu.
  const run = page.getByRole("menuitem", { name: "Upscale", exact: true }).last();
  await run.click();
  await expect.poll(() => submitted.length).toBe(1);
  expect(submitted[0]).toEqual({
    galleryItemId: source.id,
    quality: "balanced",
    target: 0,
    faceDetail: false,
  });
  // The settings keep the menu open and are remembered for the next run.
  await viewerAction(page, "Upscale");
  await quality.getByText("High", { exact: true }).click();
  const face = page.getByRole("menuitem", { name: "Face Detail", exact: true });
  await expect(face).toHaveAttribute("aria-checked", "false");
  await face.click();
  await expect(face).toHaveAttribute("aria-checked", "true");
  await run.click();
  await expect.poll(() => submitted.length).toBe(2);
  expect(submitted[1]).toMatchObject({ quality: "high", faceDetail: true });
  await viewerAction(page, "Upscale");
  await expect(quality.getByRole("radio", { name: "High", exact: true })).toBeChecked();
  await expect(face).toHaveAttribute("aria-checked", "true");
});

test("Upscale remembers the selected engine and sends it with the gallery request", async ({
  page,
}) => {
  const state = await fixtures(page);
  state.gallery.push({ ...source });
  const submitted: UpscaleRequest[] = [];
  await page.route("**/api/upscale/status*", (route) => {
    const choice = new URL(route.request().url()).searchParams.get("engine") as UpscaleEngine;
    return route.fulfill({
      json: {
        ...upscaleCapabilities,
        engines: ["kandinsky-image", "seedvr2"],
        engine: choice,
        qualities: choice === "seedvr2" ? upscaleCapabilities.qualities : [],
      },
    });
  });
  await page.route("**/api/upscale", (route) => {
    submitted.push(route.request().postDataJSON());
    return route.fulfill({
      json: { ok: true, jobId: "upscale-engine-job", revision: 1, plan: {} },
    });
  });

  await page.goto("/images");
  await page.getByRole("button", { name: "Open image: Upscale Study", exact: true }).click();
  await viewerAction(page, "Upscale");
  await page.getByRole("menuitem", { name: "Upscale Model" }).click();
  await page.getByRole("menuitemradio", { name: "Kandinsky ImageSR 2.0" }).click();
  const run = page.getByRole("menuitem", { name: "Upscale", exact: true }).last();
  await expect(run).toBeHidden();
  await viewerAction(page, "Upscale");
  await run.click();
  await expect.poll(() => submitted[0]?.engine).toBe("kandinsky-image");
  await viewerAction(page, "Upscale");
  await page.getByRole("menuitem", { name: "Upscale Model" }).click();
  await expect(page.getByRole("menuitemradio", { name: "Kandinsky ImageSR 2.0" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
});

test("Upscale lists Face Detail, disabled and off when the worker can't run it", async ({
  page,
}) => {
  const state = await fixtures(page);
  state.gallery.push({ ...source });
  await page.route("**/api/upscale/status*", (route) =>
    route.fulfill({
      json: {
        ...upscaleCapabilities,
        quality: "balanced",
        faceDetail: { nodesInstalled: true, missingNodes: [], detectors: [], samModels: [] },
      },
    }),
  );
  await page.goto("/images");
  await page.getByRole("button", { name: "Open image: Upscale Study", exact: true }).click();
  await viewerAction(page, "Upscale");
  const face = page.getByRole("menuitem", { name: "Face Detail", exact: true });
  await expect(face).toBeDisabled();
  await expect(face).toHaveAttribute("aria-checked", "false");
});

test("Upscale quality, 2K/4K size and face detail reach one submission while pending", async ({
  page,
}) => {
  const state = await fixtures(page);
  state.gallery.push({ ...source });
  const submitted: UpscaleRequest[] = [],
    checkedQualities: string[] = [];
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/upscale/status*", (route) => {
    const quality = new URL(route.request().url()).searchParams.get("quality") || "balanced";
    checkedQualities.push(quality);
    return route.fulfill({ json: { ...upscaleCapabilities, quality } });
  });
  await page.route("**/api/upscale", async (route) => {
    const body: UpscaleRequest = route.request().postDataJSON();
    submitted.push(body);
    if (submitted.length === 1) await pending;
    const size = body.target || 2048;
    await route.fulfill({
      json: {
        ok: true,
        jobId: `upscale-${submitted.length}`,
        revision: 1,
        plan: {
          quality: body.quality,
          sourceWidth: 1024,
          sourceHeight: 1024,
          estimatedWidth: size,
          estimatedHeight: size,
          scale: size / 1024,
        },
      },
    });
  });
  try {
    await page.goto("/images");
    await page.getByRole("button", { name: "Open image: Upscale Study", exact: true }).click();
    // Every setting is in the menu: quality, size and Face Detail.
    await viewerAction(page, "Upscale");
    const quality = page.getByRole("radiogroup", { name: "Upscale Quality", exact: true });
    const size = page.getByRole("radiogroup", { name: "Upscale Size", exact: true });
    const face = page.getByRole("menuitem", { name: "Face Detail", exact: true });
    const run = page.getByRole("menuitem", { name: "Upscale", exact: true }).last();
    await expect(size.getByRole("radio", { name: "Auto", exact: true })).toBeChecked();
    await quality.getByText("High", { exact: true }).click();
    await size.getByText("4K", { exact: true }).click();
    await face.click();
    await run.click();
    await expect.poll(() => submitted.length).toBe(1);
    expect(submitted[0]).toEqual({
      galleryItemId: source.id,
      quality: "high",
      target: 4096,
      faceDetail: true,
    });
    // One run at a time: Upscale waits for the first.
    const upscale = page
      .getByRole("dialog", { name: "Generation", exact: true })
      .getByRole("button", { name: "Upscale", exact: true });
    await expect(upscale).toBeDisabled();
    release();
    await expect(upscale).toBeEnabled();
    await upscale.click();
    // The settings were remembered.
    await expect(quality.getByRole("radio", { name: "High", exact: true })).toBeChecked();
    await expect(size.getByRole("radio", { name: "4K", exact: true })).toBeChecked();
    await quality.getByText("Fast", { exact: true }).click();
    await size.getByText("2K", { exact: true }).click();
    await face.click();
    await run.click();
    await expect.poll(() => submitted.length).toBe(2);
    expect(submitted[1]).toEqual({
      galleryItemId: source.id,
      quality: "fast",
      target: 2048,
      faceDetail: false,
    });
    expect(checkedQualities).toEqual(expect.arrayContaining(["high", "fast"]));
  } finally {
    release();
  }
});

test("A new upscale is offered after the worker and its models are ready", async ({ page }) => {
  const state = await fixtures(page);
  state.gallery.push({ ...source });
  let worker: "offline" | "missing models" | "ready" = "offline";
  const submitted: UpscaleRequest[] = [];
  await page.route("**/api/upscale/status*", (route) =>
    worker === "offline"
      ? route.fulfill({ status: 503, json: { error: "The selected upscale worker is offline." } })
      : route.fulfill({
          json: {
            ...upscaleCapabilities,
            ready: worker === "ready",
            missingModels: worker === "ready" ? [] : ["dit"],
          },
        }),
  );
  await page.route("**/api/upscale", (route) => {
    submitted.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true, jobId: "upscale", revision: 1, plan: {} } });
  });
  const open = async () => {
    await page.goto("/images");
    const status = page.waitForResponse((response) =>
      response.url().includes("/api/upscale/status?"),
    );
    await page.getByRole("button", { name: "Open image: Upscale Study", exact: true }).click();
    await status;
  };
  const viewer = page.getByRole("dialog", { name: "Generation", exact: true });
  const upscale = viewer.getByRole("button", { name: "Upscale", exact: true });
  await open();
  await expect(upscale).toHaveCount(0);
  worker = "missing models";
  await open();
  await expect(upscale).toHaveCount(0);
  worker = "ready";
  await open();
  await viewerAction(page, "Upscale");
  await page.getByRole("menuitem", { name: "Upscale", exact: true }).click();
  await expect.poll(() => submitted.map(({ galleryItemId }) => galleryItemId)).toEqual([source.id]);
});

test("A running upscale can stop while its worker is offline and keeps the original", async ({
  page,
}) => {
  const state = await fixtures(page);
  const upscaling = (jobId: string) => ({
    ...source,
    id: jobId.replace("job", "item"),
    jobId: `${jobId}-source`,
    prompt: `Upscale Study ${jobId.at(-1)}`,
    upscale: { status: "running", jobId },
  });
  for (const jobId of ["upscale-job-1", "upscale-job-2"]) {
    const item = upscaling(jobId);
    state.gallery.push(item);
    state.jobs.push({
      id: jobId,
      sessionId: "upscale-session",
      operation: "upscale",
      status: "running",
      progress: { value: 1, max: 4 },
      input: { prompt: item.prompt, galleryItemId: item.id },
      items: [],
      outputs: [],
      createdAt: stamp,
    });
  }
  const cancelled: string[] = [];
  await page.route("**/api/upscale/status*", (route) =>
    route.fulfill({ status: 503, json: { error: "The selected upscale worker is offline." } }),
  );
  await page.route("**/api/queue/*/cancel", (route) => {
    const jobId = new URL(route.request().url()).pathname.split("/")[3];
    cancelled.push(jobId);
    const job = state.jobs.find((entry) => entry.id === jobId);
    job.status = "cancelled";
    const item = state.gallery.find((entry) => entry.upscale?.jobId === jobId);
    item.upscale = { ...item.upscale, status: "cancelled" };
    return route.fulfill({ json: { job } });
  });
  await page.goto("/images");
  // The tile keeps its picture and offers Stop at its foot.
  await page.getByRole("button", { name: "Stop Upscale of Upscale Study 1", exact: true }).click();
  await expect.poll(() => cancelled).toEqual(["upscale-job-1"]);
  await expect(
    page.getByRole("button", { name: "Stop Upscale of Upscale Study 1", exact: true }),
  ).toHaveCount(0);
  // The viewer stops the other from its Upscale menu.
  await page.getByRole("button", { name: "Open image: Upscale Study 2", exact: true }).click();
  await viewerAction(page, "Upscale", "Stop Upscale");
  await expect.poll(() => cancelled).toEqual(["upscale-job-1", "upscale-job-2"]);
  const viewer = page.getByRole("dialog", { name: "Generation", exact: true });
  await viewer.getByRole("button", { name: "Generation Details", exact: true }).click();
  await expect(page.getByText("Cancelled", { exact: true })).toBeVisible();
});

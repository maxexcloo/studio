import { expect, test } from "@playwright/test";

import {
  expandComposer,
  finishTyping,
  fixtures,
  image,
  pressGenerate,
  profiles,
  serveDream,
  serveRetries,
  stamp,
} from "./fixtures";

test("Settings restores a section scrolled immediately before navigation @shared", async ({
  page,
}) => {
  await fixtures(page);
  await serveDream(page);
  await page.setViewportSize({ width: 1250, height: 620 });
  await page.goto("/settings#dream");
  await expect(page.getByText("Pause After Unseen", { exact: true })).toBeVisible();
  const sidebar = page.getByRole("navigation", { name: "Settings Sections" });
  const before = await sidebar
    .getByRole("link", { name: "About", exact: true })
    .evaluate((link) => {
      const body = link.closest<HTMLElement>(".mantine-Modal-body")!;
      body.scrollTop = 240;
      const position = body.scrollTop;
      (link as HTMLElement).click();
      return position;
    });
  expect(before).toBeGreaterThan(0);
  await expect(page).toHaveURL(/#about$/);
  await sidebar.getByRole("link", { name: "Dream", exact: true }).click();
  await expect(page).toHaveURL(/#dream$/);
  await expect
    .poll(() => sidebar.evaluate((nav) => nav.closest(".mantine-Modal-body")?.scrollTop))
    .toBe(before);
});

test("Images and Videos tabs keep an expanding bottom composer", async ({ page }, testInfo) => {
  const state = await fixtures(page);
  await page.goto("/");
  if (testInfo.project.use.isMobile) await expandComposer(page);
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("An amber bird");
  await finishTyping(page);
  const primary = page.getByRole("button", { name: "Generate Image", exact: true });
  await expect(primary).toBeEnabled();
  const visual = await primary.evaluate((element) => {
    const style = getComputedStyle(element);
    // Desktop's arrow, or a phone's whole label.
    const label = element.querySelector("svg") ?? element;
    return {
      color: style.color,
      background: style.backgroundColor,
      clipped: label.getBoundingClientRect().width === 0,
      overflow: document.documentElement.scrollWidth > innerWidth,
    };
  });
  const luminance = (color: string) => {
    const channels = color
      .match(/[\d.]+/g)!
      .slice(0, 3)
      .map(Number)
      .map((value) => value / 255)
      .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  };
  const a = luminance(visual.color),
    b = luminance(visual.background);
  expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toBeGreaterThanOrEqual(4.5);
  expect(visual.clipped).toBe(false);
  expect(visual.overflow).toBe(false);
  await pressGenerate(page);
  await expect(page).toHaveURL("/images");
  await expect.poll(() => state.jobs.length).toBe(1);
  await expect(
    page.getByRole("button", { name: "Open image: Amber Bird", exact: true }),
  ).toBeVisible();
  await expandComposer(page);
  await page.getByRole("combobox", { name: "Model", exact: true }).click();
  await page.getByRole("option", { name: /^Image Fast\b/ }).click();
  await pressGenerate(page);
  await expect.poll(() => state.jobs.length).toBe(2);
  expect(state.jobs[1].input.profileId).toBe("image:fast");
  if (testInfo.project.use.isMobile)
    await expect(page.getByRole("dialog", { name: "Generate" })).toBeHidden();
  await page.getByRole("link", { name: "Videos", exact: true }).first().click();
  await expect(page).toHaveURL(/\/videos$/);
  await expect(page.getByRole("heading", { name: "Videos", exact: true })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Generate Video", exact: true })).toBeVisible();
});

test("Retry pending state holds while unrelated jobs remain cancellable", async ({
  isMobile,
  page,
}) => {
  const state = await fixtures(page);
  const input = {
    ...profiles[0].defaults,
    kind: "image",
    profileId: "image:test",
    prompt: "Retry Study",
    referenceAssets: [],
  };
  state.jobs.push(
    ...["failed", "running"].map((status, index) => ({
      id: `retry-${index}`,
      sessionId: "retry-session",
      operation: "image",
      input,
      status,
      items: [],
      outputs: [],
      createdAt: stamp,
      updatedAt: stamp,
    })),
  );
  let calls = 0;
  let release!: () => void;
  const accepted = new Promise<void>((resolve) => {
    release = resolve;
  });
  await serveRetries(page, state, async ([id]) => {
    calls++;
    await accepted;
    return [{ id, replacement: "replacement-job" }];
  });
  try {
    await page.goto("/images");
    await page.getByRole("button", { name: "Open Status", exact: true }).click();
    const queue = page.getByRole("dialog", { name: "Queue", exact: true });
    // WebKit can click a row while the phone sheet is still rising to its final position.
    if (isMobile)
      await expect.poll(() => queue.evaluate((sheet) => sheet.getBoundingClientRect().top)).toBe(0);
    const retry = queue.getByRole("button", { name: "Retry", exact: true });
    await retry.click();
    await expect.poll(() => calls).toBe(1);
    await expect(retry).toBeDisabled();
    await queue.getByRole("button", { name: "Stop", exact: true }).click();
    await expect.poll(() => state.jobs[1].status).toBe("cancelled");
    expect(calls).toBe(1);
    release();
    // The accepted retry takes the failed original out of the queue.
    await expect(retry).toHaveCount(0);
  } finally {
    release();
  }
});

test("A cloud retry names the local model in Queue and the source model in Details @shared", async ({
  page,
}) => {
  const { jobs, gallery } = await fixtures(page);
  const prompt = "Cloud Retry Study";
  const settings = {
    profileId: "image:test",
    profileName: "Image Quality",
    fallbackFrom: {
      provider: "cliproxyapi",
      profileId: "cloud:example",
      model: "Cloud Image",
      reason: "Provider quota reached",
    },
  };
  const job = {
    id: "cloud-retry",
    sessionId: "cloud-retry-session",
    operation: "image",
    input: { kind: "image", prompt, ...settings },
    status: "running",
    items: [],
    outputs: [],
    createdAt: stamp,
    updatedAt: stamp,
  };
  jobs.push(job);

  await page.goto("/images");
  await page.getByRole("button", { name: "Open Status", exact: true }).click();
  const queue = page.getByRole("dialog", { name: "Queue", exact: true });
  await expect(queue.getByText("Retried on Image Quality", { exact: true })).toBeVisible();

  const item = {
    id: "cloud-retry-image",
    jobId: job.id,
    type: "image",
    status: "done",
    url: image,
    thumbnailUrl: image,
    prompt,
    width: 1024,
    height: 1024,
    createdAt: stamp,
    settings,
  };
  Object.assign(job, { status: "completed", items: [item], outputs: [item] });
  gallery.push(item);
  await page.reload();
  await page.getByRole("button", { name: `Open image: ${prompt}`, exact: true }).click();
  const viewer = page.getByRole("dialog", { name: "Generation", exact: true });
  await viewer.getByRole("button", { name: "Generation Details", exact: true }).click();
  const details = viewer.getByRole("complementary", { name: "Generation Details", exact: true });
  await expect(details.getByText("Retried From", { exact: true })).toBeVisible();
  await expect(details.getByText("Cloud Image", { exact: true })).toBeVisible();
});

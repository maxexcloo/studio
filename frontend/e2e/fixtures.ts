// Shared by every browser spec: Studio's address from global setup, the data it seeded and the
// API helpers that seed it. Specs read the seed and never change it, so they run in parallel.
import { randomUUID } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";

import {
  type APIRequestContext,
  type Locator,
  type Page,
  test as base,
  expect,
} from "@playwright/test";

export { expect };

/** What global setup seeded, for specs to open. */
export interface Seeded {
  conversation: string;
  /** Every generated and uploaded item, newest first. */
  media: number[];
  project: number;
  /** The uploaded items, which Gallery leaves to Uploads. */
  uploads: number[];
  /** The result set of a job that made several images. */
  set: string;
}

// Playwright reads a fixture's dependencies from its destructured first parameter, even when empty.
// oxlint-disable no-empty-pattern
export const test = base.extend<{ seeded: Seeded }>({
  baseURL: async ({}, use) => use(process.env.STUDIO_URL),
  seeded: async ({}, use) => use(JSON.parse(process.env.STUDIO_FIXTURES!) as Seeded),
});
// oxlint-enable no-empty-pattern

/**
 * Opens a Studio path. A new browser's first load reloads once to adopt the account's saved state,
 * which would cut into the spec's first actions, so the account is already known to the page.
 */
export async function open(page: Page, path: string) {
  const me = (await (await page.request.get("/api/me")).json()) as { id: number };
  await page.addInitScript((id) => localStorage.setItem("studio:account", id), String(me.id));
  return page.goto(path);
}

/** Waits for the page's fonts and images, which load after the landmarks that show it rendered. */
export async function settled(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() => [...document.images].every((image) => image.complete));
}

/** Waits for Studio to finish work it started; seeding is the only place that waits on it. */
async function until<T>(read: () => Promise<T>, done: (value: T) => boolean) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const value = await read();
    if (done(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Studio did not finish the seeded work");
}

async function json<T>(response: Promise<Awaited<ReturnType<APIRequestContext["get"]>>>) {
  const result = await response;
  if (!result.ok()) throw new Error(`${result.url()}: ${result.status()} ${await result.text()}`);
  return (await result.json()) as T;
}

/** A solid PNG, so uploads differ from the fake Radiance's results without image tooling. */
export function solidPng(width: number, height: number, [red, green, blue]: number[]) {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const frame = Buffer.alloc(body.length + 8);
    frame.writeUInt32BE(data.length, 0);
    body.copy(frame, 4);
    frame.writeUInt32BE(crc32(body), body.length + 4);
    return frame;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2], 8);
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) row.set([red!, green!, blue!], 1 + x * 3);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Queues a generation on the fake Radiance and returns its results once it finishes; the prompt
 * `fixture:fail` makes it fail. `job` makes it from a parent by an action, such as an edit, or
 * on another kind and model, such as a clip on fixture-video.
 */
export async function generate(
  api: APIRequestContext,
  request: Record<string, unknown>,
  expected = "done",
  job: Partial<{ action: string; kind: string; model: string; parentId: number }> = {},
) {
  const queued = await json<{ id: number }>(
    api.post("/api/jobs", {
      data: { kind: "image", model: "fixture-image", request, ...job },
    }),
  );
  const done = await until(
    () => json<{ results?: { id: number }[]; status: string }>(api.get(`/api/jobs/${queued.id}`)),
    (value) => value.status !== "queued" && value.status !== "running",
  );
  if (done.status !== expected) throw new Error(`Job ${queued.id} ended ${done.status}`);
  return { id: queued.id, results: (done.results ?? []).map((r) => r.id) };
}

export async function upload(
  api: APIRequestContext,
  name: string,
  colour: number[],
  [width, height] = [384, 512],
) {
  const [row] = await json<{ media?: { id: number } }[]>(
    api.post("/api/media/import", {
      multipart: { file: { buffer: solidPng(width, height, colour), mimeType: "image/png", name } },
    }),
  );
  return row!.media!.id;
}

/**
 * Starts a chat titled `title` whose turns each ask the fake chat model to generate one prompt, and
 * returns its ID once every turn's run has saved.
 */
export async function chatRuns(api: APIRequestContext, title: string, prompts: string[]) {
  const { id } = await json<{ id: string }>(
    api.post("/api/plugins/chat/conversations", {
      data: { title: "New Chat", model: "fixture-chat" },
    }),
  );
  // Renamed, the chat keeps its title rather than taking one from its first reply.
  await json(
    api.put(`/api/plugins/chat/conversations/${id}`, { data: { title, model: "fixture-chat" } }),
  );
  for (const prompt of prompts) {
    const call = JSON.stringify({ prompt, models: ["fixture-image"] });
    await json(
      api.post(`/api/plugins/chat/conversations/${id}/messages`, {
        data: { allowGeneration: true, content: `fixture:tool generate ${call}` },
      }),
    );
    await until(
      () =>
        json<{ conversation: { status: string } }>(
          api.get(`/api/plugins/chat/conversations/${id}`),
        ),
      (value) => value.conversation.status !== "running",
    );
  }
  await until(
    () => json<{ items: unknown[] | null }>(api.get(`/api/sets?origin=chat&origin-ref=${id}`)),
    (value) => value.items?.length === prompts.length,
  );
  return id;
}

/** Seeds one account's Library, gallery, result set, chat and Dream project, in a fixed order. */
export async function seed(api: APIRequestContext): Promise<Seeded> {
  for (const [path, data] of [
    ["models/fixture-image", { name: "Fixture Image", data: { kind: "image", family: "sdxl" } }],
    [
      "styles/golden-hour",
      {
        name: "Golden Hour",
        data: {
          kind: "change",
          instruction: "Light it at golden hour.",
          group: "Lighting & Weather",
        },
      },
    ],
  ] as const)
    await json(api.put(`/api/plugins/library/items/${path}`, { data }));
  const uploads = [];
  for (const [name, colour] of [
    ["Coast.png", [38, 104, 156]],
    ["Desert.png", [214, 140, 69]],
  ] as const)
    uploads.push(await upload(api, name, [...colour]));
  const single = await generate(api, { prompt: "A gum tree at dawn", seed: 1, size: "1024x768" });
  const set = await generate(api, {
    prompt: "Harbour lights after rain",
    count: 4,
    seed: 2,
    size: "1024x768",
  });
  // A failed job stays in the queue.
  await generate(api, { prompt: "fixture:fail", seed: 3, size: "1024x768" }, "failed");
  const { id: conversation } = await json<{ id: string }>(
    api.post("/api/plugins/chat/conversations", {
      data: { title: "Gum Tree Ideas", model: "fixture-chat" },
    }),
  );
  await json(
    api.post(`/api/plugins/chat/conversations/${conversation}/messages`, {
      data: { content: "fixture:reply Try a low sun behind the trunk." },
    }),
  );
  await until(
    () =>
      json<{ conversation: { status: string } }>(
        api.get(`/api/plugins/chat/conversations/${conversation}`),
      ),
    (value) => value.conversation.status !== "running",
  );
  const project = await json<{ id: number }>(
    api.post("/api/plugins/dream/projects", {
      data: {
        name: "Coastal Light",
        brief: { description: "Quiet harbours and coastlines in soft light." },
        enabled: true,
      },
    }),
  );
  return {
    conversation,
    media: [...set.results.toReversed(), ...single.results, ...uploads.toReversed()],
    project: project.id,
    set: String(set.id),
    uploads,
  };
}

/** A name no other spec or seeded record shares; no commas, so as a prompt it is also the title. */
export const unique = (words: string) => `${words} ${randomUUID().slice(0, 8)}`;

export const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) < 600;

/**
 * Runs `use` on the gallery's active filter chips: in the toolbar on desktop, inside the Filter
 * popup on phones, which it opens and closes again.
 */
export async function withActiveFilters(page: Page, use: (chips: Locator) => Promise<void>) {
  const phone = isPhone(page);
  if (phone) await page.getByRole("button", { name: "Gallery Filters", exact: true }).click();
  await use(page.getByRole("group", { name: "Active Filters", exact: true }));
  if (phone) await page.getByRole("button", { name: "Done", exact: true }).click();
}

/** Opens the composer from its compact prompt: the docked editor, or the phone's Generate sheet. */
export async function expandComposer(page: Page) {
  await page.locator("[data-composer-prompt]").click();
  const composer = page
    .getByRole("region", { name: "Generate", exact: true })
    .or(page.getByRole("dialog", { name: "Generate", exact: true }));
  await expect(composer.getByRole("combobox", { name: "Model", exact: true })).toBeVisible();
  return composer;
}

/** Types a prompt into the open composer and presses its Generate. */
export async function submitPrompt(page: Page, prompt: string, name = "Generate Image") {
  const composer = await expandComposer(page);
  await composer.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
  await composer.getByRole("button", { name, exact: true }).click();
  // Phones close the sheet themselves; desktop keeps the composer open for the next prompt.
  if (!isPhone(page))
    await composer.getByRole("textbox", { name: "Prompt", exact: true }).press("Escape");
  await expect(composer).toBeHidden();
}

/** A gallery tile's open button, named by its kind and title. */
export const tile = (page: Page, title: string, kind = "image") =>
  page.getByRole("button", { name: `Open ${kind}: ${title}`, exact: true });

/** The open viewer, a dialog named Generation. */
export const viewer = (page: Page) => page.getByRole("dialog", { name: "Generation", exact: true });

/** The viewer's details: docked beside the image on desktop, a sheet named by the title on phones. */
export async function openDetails(page: Page, title: string) {
  await viewer(page).getByRole("button", { name: "Generation Details", exact: true }).click();
  const details = page
    .getByRole("complementary", { name: "Generation Details", exact: true })
    .or(page.getByRole("dialog", { name: title, exact: true }));
  await expect(details).toBeVisible();
  return details;
}

/** Chooses a view from the gallery toolbar's view menu. */
export async function chooseView(page: Page, view: string) {
  await page.getByRole("button", { name: "Gallery View", exact: true }).click();
  await page.getByRole("menuitem", { name: view, exact: true }).click();
}

/** Opens the header's Queue popover. */
export async function openQueue(page: Page) {
  await page.getByRole("button", { name: "Open Queue", exact: true }).click();
  const queue = page.getByRole("dialog", { name: "Queue", exact: true });
  await expect(queue).toBeVisible();
  return queue;
}

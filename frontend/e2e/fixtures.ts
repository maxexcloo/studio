// Shared by every browser spec: Studio's address from global setup, the data it seeded and the
// API helpers that seed it. Specs read the seed and never change it, so they run in parallel.
import { crc32, deflateSync } from "node:zlib";

import { type APIRequestContext, type Page, test as base, expect } from "@playwright/test";

export { expect };

/** What global setup seeded, for specs to open. */
export interface Seeded {
  conversation: string;
  /** Every generated and uploaded item, newest first. */
  media: number[];
  project: number;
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
 * `fixture:fail` makes it fail.
 */
export async function generate(
  api: APIRequestContext,
  request: Record<string, unknown>,
  expected = "done",
) {
  const job = await json<{ id: number }>(
    api.post("/api/jobs", { data: { kind: "image", model: "fixture-image", request } }),
  );
  const done = await until(
    () => json<{ resultIds?: number[]; status: string }>(api.get(`/api/jobs/${job.id}`)),
    (value) => value.status !== "queued" && value.status !== "running",
  );
  if (done.status !== expected) throw new Error(`Job ${job.id} ended ${done.status}`);
  return { id: job.id, results: done.resultIds ?? [] };
}

export async function upload(api: APIRequestContext, name: string, colour: number[]) {
  const [row] = await json<{ media?: { id: number } }[]>(
    api.post("/api/media/import", {
      multipart: { file: { buffer: solidPng(384, 512, colour), mimeType: "image/png", name } },
    }),
  );
  return row!.media!.id;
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
    n: 4,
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
  };
}

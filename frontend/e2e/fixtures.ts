// Shared by every browser spec: Studio's address from global setup, the data it seeded and the
// API helpers that seed it. Specs read the seed and never change it, so they run in parallel.
import { randomUUID } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";

import {
  type APIRequestContext,
  type Page,
  type Request,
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
  // An uncaught error or a crashed page fails the test with its message, not a later timeout.
  // The page reports its own: WebKit's "pageerror" also carries what the console logs, such as a
  // caught fetch that a reload cut short.
  page: async ({ page }, use) => {
    const errors: string[] = [];
    await page.exposeFunction("reportUncaught", (text: string) => errors.push(text));
    await page.addInitScript(() => {
      const report = (reason: unknown) =>
        (window as unknown as { reportUncaught: (text: string) => void }).reportUncaught(
          reason instanceof Error
            ? `${reason.name}: ${reason.message}\n${reason.stack}`
            : String(reason),
        );
      // Without an error object it is a browser notice, such as a ResizeObserver loop.
      addEventListener("error", (event) => event.error !== null && report(event.error));
      addEventListener("unhandledrejection", (event) => report(event.reason));
    });
    page.on("crash", () => errors.push("The page crashed"));
    await use(page);
    // A request a spec was still answering as it ended is no failure.
    await page.unrouteAll({ behavior: "ignoreErrors" });
    expect(errors, "uncaught page errors").toEqual([]);
  },
  seeded: async ({}, use) => use(JSON.parse(process.env.STUDIO_FIXTURES!) as Seeded),
});
// oxlint-enable no-empty-pattern

export async function open(page: Page, path: string) {
  await page.goto(path);
  // A phone's composer opens once its controls can show; until then its bar holds a prompt that takes no typing.
  if (path.startsWith("/create") && isPhone(page))
    await expect(page.getByRole("dialog", { name: "Composer", exact: true })).toBeVisible();
}

/**
 * Holds the first request for the code file named `name`, so a test can drop the connection while it
 * loads: `asked` settles once the page wants it and `lose` fails it. Asked for again, it loads.
 */
export async function losesCode(page: Page, name: string) {
  const asked = Promise.withResolvers<void>();
  const lost = Promise.withResolvers<void>();
  await page.route(
    new RegExp(`/assets/${name}-[^/]*\\.js$`),
    async (route) => {
      asked.resolve();
      await lost.promise;
      await route.abort("internetdisconnected");
    },
    { times: 1 },
  );
  return { asked: asked.promise, lose: () => lost.resolve() };
}

/**
 * Holds the first request to an address `match` takes (with `json`, answered with that), so a test can
 * act before its answer: `asked` settles once the page sends it, and `answer` lets it arrive and be
 * drawn.
 */
export async function holdFirst(
  page: Page,
  match: (url: URL) => boolean,
  json?: object,
  /** Holds the first that writes, as the page may read the same address meanwhile. */
  writes = false,
) {
  const asked = Promise.withResolvers<Request>();
  const held = Promise.withResolvers<void>();
  // Counted here rather than by `times`: as the last such route goes, every request still held does.
  let first = true;
  await page.route(match, async (route) => {
    if (!first || (writes && route.request().method() === "GET")) return route.fallback();
    first = false;
    asked.resolve(route.request());
    await held.promise;
    await (json ? route.fulfill({ json }) : route.continue());
  });
  const answer = async () => {
    held.resolve();
    await (await (await asked.promise).response())!.finished();
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
  };
  return { asked: asked.promise, answer };
}

/**
 * Waits for the page's fonts and the images in view, which load after the landmarks that show it
 * rendered. Lazy images hidden on pages mounted ahead, or out of view, may never load, nor may those
 * a popup's or dialog's scroller clips.
 */
export async function settled(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() =>
    [...document.images].every((image) => {
      if (image.complete || !image.checkVisibility({ visibilityProperty: true })) return true;
      let { bottom, left, right, top } = image.getBoundingClientRect();
      const clip = (box: { bottom: number; left: number; right: number; top: number }) => {
        bottom = Math.min(bottom, box.bottom);
        left = Math.max(left, box.left);
        right = Math.min(right, box.right);
        top = Math.max(top, box.top);
      };
      clip({ bottom: innerHeight, left: 0, right: innerWidth, top: 0 });
      for (let at = image.parentElement; at && at !== document.body; at = at.parentElement)
        if (getComputedStyle(at).overflowY !== "visible") clip(at.getBoundingClientRect());
      return bottom <= top || right <= left;
    }),
  );
}

/**
 * Gives a page an appearance of its own, so the account keeps its look for the other specs. Held
 * back, the event stream can't bring what they save.
 */
export async function ownAppearance(page: Page, appearance: object = {}) {
  await page.route(/\/api\/events/, () => {});
  await page.route("**/api/preferences", (route) => {
    if (route.request().method() === "PATCH")
      appearance = { ...appearance, ...route.request().postDataJSON().appearance };
    return route.fulfill({ json: { appearance, enhance: "off", imageModel: "fixture-image" } });
  });
}

/** Reads the account as one that never chose an image model, so images start as drafts. Held back, the event stream can't bring its own. */
export async function noImageModel(page: Page) {
  await page.route(/\/api\/events/, () => {});
  await page.route("**/api/preferences", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), imageModel: "" } });
  });
}

/** Waits for Studio to finish work it started; seeding is the only place that waits on it. */
export async function until<T>(read: () => Promise<T>, done: (value: T) => boolean) {
  for (let attempt = 0; attempt < 500; attempt++) {
    const value = await read();
    if (done(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Studio did not finish the seeded work");
}

async function json<T>(response: Promise<Awaited<ReturnType<APIRequestContext["get"]>>>) {
  const result = await response;
  if (!result.ok()) throw new Error(`${result.url()}: ${result.status()} ${await result.text()}`);
  return (await result.json()) as T;
}

/**
 * A colour for an upload of its own. Studio adds the same file once, so a fixed colour that another spec
 * or an earlier try uploaded answers with that older item, far down a list, not a new arrival.
 */
export const randomColour = () => [0, 1, 2].map(() => Math.floor(Math.random() * 256));

/** A solid PNG, so uploads differ from the fake Radiance's results without image tooling. Identical bytes import as one item, so the colour defaults to a random one. */
export function solidPng(width: number, height: number, [red, green, blue] = randomColour()) {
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
  job: Partial<{
    action: string;
    kind: string;
    model: string;
    parentId: number;
    trail: string;
  }> = {},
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
        data: { content: `fixture:tool generate ${call}` },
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
  const { items } = await until(
    () =>
      json<{ items: { id: number }[] | null }>(api.get(`/api/sets?origin=chat&origin-ref=${id}`)),
    (value) => value.items?.length === prompts.length,
  );
  // Each run takes its prompt as its name, in place of the start of its request.
  const runs = items!.map((run) => run.id).sort((a, b) => a - b);
  for (const [i, prompt] of prompts.entries())
    await json(api.put(`/api/sets/${runs[i]}`, { data: { title: prompt } }));
  return id;
}

/** Seeds one account's Library, gallery, result set, chat and Dream project, in a fixed order. */
export async function seed(api: APIRequestContext): Promise<Seeded> {
  // A Studio in use, so no spec meets the setup steps but their own.
  await api.post("/api/admin/setup");
  // Prompts run as typed, so results and titles stay what the specs asked for, and images start on a
  // model that takes references, not as drafts, which model-speeds covers.
  await json(
    api.patch("/api/preferences", { data: { enhance: "off", imageModel: "fixture-image" } }),
  );
  for (const [path, data] of [
    // Studio made its record from the old list of Dream's models in global-setup's studio.yaml.
    [
      "models/fixture-image",
      { name: "Fixture Image", data: { kind: "image", dream: true }, version: 1 },
    ],
    [
      "styles/golden-hour",
      {
        name: "Fixture Golden Hour",
        data: {
          kind: "change",
          instruction: "Light it at golden hour.",
          group: "Scene",
        },
      },
    ],
  ] as const)
    await json(api.put(`/api/library/items/${path}`, { data: { ...data, review: true } }));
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

/**
 * A name no other spec or seeded record shares. As a prompt it is also the title when it is up to
 * six words in Title Case with no commas or leading article; its last words start with a digit, as
 * a title would capitalise a letter. A search also lists what holds most of its words, so enough of
 * them are the name's own that a retry or another project's item with the rest never matches.
 */
export function unique(words: string) {
  const shared = words
    .split(" ")
    .filter((word) => !/^(an?|and|at|by|in|of|on|the|to)$/i.test(word));
  const own = Array.from(
    { length: Math.ceil((shared.length + 1) / 2) },
    () => `7${randomUUID().slice(0, 7)}`,
  );
  return [words, ...own].join(" ");
}

export const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) < 600;

/** The open viewer, a dialog named Generation. */
export const viewer = (page: Page) => page.getByRole("dialog", { name: "Generation", exact: true });

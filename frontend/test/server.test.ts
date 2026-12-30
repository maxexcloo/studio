// Boots the Studio binary named by STUDIO_BINARY in single-user mode against a stub Radiance and
// checks that a job submitted through the cache reaches it over the event stream.
import { spawn } from "node:child_process";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { MutationObserver } from "@tanstack/query-core";
import { EventSource } from "eventsource";
import { afterAll, beforeAll, expect, test, vi } from "vitest";

import type { StoreJob, StoreMedia } from "../src/api/types.gen.ts";
import { createQueryClient } from "../src/data/cache/client.ts";
import type { Pages } from "../src/data/cache/lists.ts";
import { keys, queries } from "../src/data/cache/queries.ts";
import { submitMutation } from "../src/data/changes/mutations.ts";
import { startSync, type Sync } from "../src/data/changes/sync.ts";
import type { Preview } from "../src/data/items/jobs.ts";

// Node has no page to hide or take offline.
vi.mock("../src/data/changes/stream.ts", async (original) => ({
  ...(await original()),
  pageLifecycle: { online: () => true, subscribe: () => () => {}, visible: () => true },
}));

const binary = process.env.STUDIO_BINARY;
if (!binary) throw new Error("STUDIO_BINARY is required");

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==";
const realFetch = globalThis.fetch;
let dir = "";
let origin = "";
let radiance: Server;
let studio: ReturnType<typeof spawn>;

async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

/** Radiance's model list and a streamed image: one partial, then the final image. */
function stubRadiance() {
  return createServer((request, response) => {
    if (request.url === "/v1/models") {
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ data: [{ id: "fixture" }], object: "list" }));
      return;
    }
    if (request.method !== "POST" || request.url !== "/v1/images/generations") {
      response.writeHead(404).end();
      return;
    }
    const image = { b64_json: PNG, output_format: "png", size: "1x1" };
    const send = (type: string, extra: object) =>
      response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...image, ...extra })}\n\n`);
    response.setHeader("Content-Type", "text/event-stream");
    send("image_generation.partial_image", { partial_image_index: 1 });
    setTimeout(() => {
      send("image_generation.completed", { seed: 1 });
      response.end();
    }, 300);
  });
}

async function started() {
  for (let attempt = 0; attempt < 100; attempt++) {
    const ok = await realFetch(`${origin}/api/ping`).then(
      (r) => r.ok,
      () => false,
    );
    if (ok) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Studio did not start");
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "studio-server-"));
  radiance = stubRadiance();
  const radiancePort = await listen(radiance);
  const probe = createServer();
  const port = await listen(probe);
  probe.close();
  origin = `http://127.0.0.1:${port}`;
  // Thumbnails come from ffmpeg; a stand-in keeps the test independent of it.
  await writeFile(
    join(dir, "ffmpeg"),
    "#!/bin/sh\nfor path do :; done\ncase \"$path\" in -) printf 'thumb';; *) printf 'thumb' > \"$path\";; esac\n",
  );
  await chmod(join(dir, "ffmpeg"), 0o700);
  const config = [
    `server: { host: "127.0.0.1", port: ${port}, public-url: "${origin}" }`,
    `data-dir: ${join(dir, "data")}`,
    "auth: { mode: single-user }",
    `radiance: { url: "http://127.0.0.1:${radiancePort}", api-key-env: RADIANCE_API_KEY }`,
  ].join("\n");
  await writeFile(join(dir, "studio.yaml"), config);
  studio = spawn(binary, ["--config", join(dir, "studio.yaml")], {
    env: {
      PATH: `${dir}${delimiter}${process.env.PATH}`,
      RADIANCE_API_KEY: "fixture-key",
    },
    stdio: ["ignore", "inherit", "inherit"],
  });
  await started();
  vi.stubGlobal("fetch", (input: string, init?: RequestInit) => realFetch(origin + input, init));
  // Node has no EventSource; this one opens the app's relative URL on Studio.
  vi.stubGlobal(
    "EventSource",
    class extends EventSource {
      constructor(url: string) {
        super(origin + url, { fetch: realFetch });
      }
    },
  );
}, 30_000);

afterAll(async () => {
  vi.unstubAllGlobals();
  studio?.kill("SIGTERM");
  radiance?.close();
  await rm(dir, { force: true, recursive: true });
});

test("a submitted job's events reach the cache", { timeout: 30_000 }, async () => {
  const client = createQueryClient(() => {});
  const sync: Sync = startSync(client);
  await vi.waitFor(() => expect(sync.stream.state().status).toBe("open"));
  await client.fetchInfiniteQuery(queries.media({}));
  const previews: string[] = [];
  client.getQueryCache().subscribe(() => {
    for (const query of client.getQueryCache().findAll({ queryKey: keys.previewLists }))
      for (const preview of (query.state.data as Preview[] | undefined) ?? [])
        previews.push(preview.url);
  });

  const job = await new MutationObserver(client, submitMutation(client)).mutate({
    kind: "image",
    model: "fixture",
    request: { prompt: "a gum tree" },
  });
  const cached = () => client.getQueryData<StoreJob>(keys.job(job.id));
  await vi.waitFor(() => expect(cached()).toMatchObject({ status: "done" }), { timeout: 20_000 });
  const [result] = (cached()?.results ?? []).map((r) => r.id);
  const gallery = client.getQueryData<Pages<StoreMedia>>(keys.media({}))?.pages[0]?.items ?? [];

  expect(previews).toContain(`/api/jobs/${job.id}/previews/0?step=1`);
  expect(gallery.map((item) => item.id)).toEqual([result]);
  expect(gallery[0]?.prompt).toBe("a gum tree");
  sync.stream.close();
});

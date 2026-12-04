import assert from "node:assert/strict";
import { type ChildProcess, fork } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import sharp from "sharp";

import type { MediaItem } from "../shared/media.ts";
import type { Profile } from "../shared/profiles.ts";
import { fixtureObjectInfo, startFakeComfy } from "./fixtures/fake-comfy.ts";
import { testVideoProfile, writeTestWorkflows } from "./fixtures/test-workflows.ts";

// The real server, started the way the launcher starts it, against a stand-in
// ComfyUI that answers with a synthetic /object_info (fixtures/) plus one model.
const here = path.dirname(fileURLToPath(import.meta.url));
const objectInfo = fixtureObjectInfo();
objectInfo.CheckpointLoaderSimple.input.required.ckpt_name[0] = [
  "sd_xl_base_1.0.safetensors",
  testVideoProfile.studio.defaults.model,
];

// The run's output, which Studio moves into its media before the job completes.
const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "white" } })
  .png()
  .toBuffer();
const fake = await startFakeComfy({
  objectInfo,
  outputFiles: new Map([["route_00001_.png", png]]),
});
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-routes-"));
writeTestWorkflows(dataDir);
fs.writeFileSync(
  path.join(dataDir, "workflows", "test-video.json"),
  JSON.stringify({
    ...testVideoProfile,
    studio: {
      ...testVideoProfile.studio,
      mediaInputs: [{ id: "start", role: "start", control: { node: "9", input: "image" } }],
    },
    9: { class_type: "LoadImage", inputs: { image: "" } },
  }),
);
let server: ChildProcess | undefined;
let base = "";

test.before(async () => {
  server = fork(path.join(here, "index.ts"), [], {
    cwd: path.join(here, ".."),
    env: {
      ...process.env,
      PORT: "0",
      HOST: "127.0.0.1",
      STUDIO_WORKERS: JSON.stringify([
        { id: "primary", url: fake.url, capabilities: ["image", "video", "upscale", "models"] },
      ]),
      STUDIO_DATA_DIR: dataDir,
      STUDIO_RELEASE_VERSION: "v2026.1.1.1",
    },
    stdio: ["ignore", "ignore", "pipe", "ipc"],
  });
  let errors = "";
  server.stderr!.on("data", (chunk) => {
    errors += chunk;
  });
  const message = await new Promise<{ url: string }>((resolve, reject) => {
    server!.on("message", resolve);
    server!.on("exit", (code) => reject(new Error(`The server exited (${code}): ${errors}`)));
  });
  base = message.url.replace("localhost", "127.0.0.1");
});

test.after(async () => {
  // SIGTERM saves the gallery before exiting, so wait for that before removing its folder.
  const exited =
    server && server.exitCode === null
      ? new Promise((resolve) => server!.once("exit", resolve))
      : null;
  server?.kill("SIGTERM");
  await exited;
  await fake.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const api = async (
  pathname: string,
  options: Omit<RequestInit, "body"> & { body?: object } = {},
) => {
  const response = await fetch(`${base}${pathname}`, {
    ...options,
    headers: { "content-type": "application/json", ...options.headers },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  return {
    status: response.status,
    headers: response.headers,
    body: await response.json().catch(() => null),
  };
};

test("the server says who it is, and an unknown API route fails as JSON", async () => {
  const ping = await api("/api/ping");
  assert.equal(ping.body.app, "studio");
  assert.equal((await api("/api/stats")).body.releaseVersion, "v2026.1.1.1");
  const unknown = await api("/api/no-such-thing");
  assert.equal(unknown.status, 404);
  assert.match(unknown.body.error, /Unknown API route/);
});

test("diagnostics name this setup for a bug report", async () => {
  const { body } = await api("/api/diagnostics");
  assert.match(body.text, /^Studio development/);
  assert.match(body.text, /\nComfyUI 0\.34\.1, on this computer; Python 3\.12, PyTorch 2\.8\.0\n/);
  assert.match(body.text, /\nGPU: Fake GPU \[cuda\], 22\.4 GB VRAM/);
  assert.equal(body.text.includes(dataDir), false);
});

test(
  "the page is served and always checked again",
  { skip: !fs.existsSync(path.join(here, "..", "dist", "index.html")) && "dist/ is not built" },
  async () => {
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get("cache-control"), "no-cache");
  },
);

test("a ready profile runs a generate request to the gallery", async () => {
  const models = await api("/api/models");
  const profile = (models.body.profiles as Profile[]).find(
    (item) => item.id === "custom:test-image",
  );
  assert.ok(profile, "the profile is offered");
  assert.equal(profile.family, "sdxl");
  const chat = "chat-a".padEnd(256, "a");
  const turn = "turn-1".padEnd(256, "a");

  const queued = fake.nextPrompt();
  const generate = await api("/api/generate", {
    method: "POST",
    body: {
      ...profile.defaults,
      kind: profile.kind,
      profileId: profile.id,
      model: profile.model,
      workflow: profile.workflow,
      prompt: "a lighthouse in fog",
      negative: "",
      count: 1,
      seed: "42",
      chat: { conversationId: chat, turnId: turn },
    },
  });
  assert.equal(generate.status, 200, JSON.stringify(generate.body));
  const jobId = generate.body.jobId;
  const prompt = await queued;
  assert.equal(prompt.client_id, jobId);
  const save = Object.entries(prompt.prompt!).find(
    ([, node]) => node.class_type === "SaveImage",
  )![0];
  fake.finish(prompt.id, {
    outputs: {
      [save]: { images: [{ filename: "route_00001_.png", subfolder: "", type: "output" }] },
    },
  });

  let job;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    job = (await api(`/api/jobs/${jobId}`)).body;
    if (job.status === "done" || job.status === "failed") break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(job.status, "done", JSON.stringify(job.failure || job));
  assert.equal(job.progress, undefined);
  const gallery = await api("/api/gallery?limit=20");
  const item = (gallery.body.items as MediaItem[]).find(
    (entry: MediaItem) => entry.jobId === jobId,
  );
  assert.ok(item);
  assert.equal(item.status, "done");
  // Moved into Studio's media before the job completed.
  assert.equal(new URL(item.url, base).searchParams.get("type"), "media");
  // `set` keeps one MCP result set's results; this run is in none.
  const set = await api("/api/gallery?limit=20&set=another-set");
  assert.equal(
    (set.body.items as MediaItem[]).some((entry: MediaItem) => entry.jobId === jobId),
    false,
  );
  // `chat` keeps one chat's results and `turn` one turn of it.
  for (const [query, listed] of [
    [`chat=${chat}`, true],
    [`chat=${chat}&turn=${turn}`, true],
    [`chat=${chat}&turn=${turn.slice(0, 200)}`, false],
    [`chat=${chat.slice(0, 200)}`, false],
  ] as const)
    assert.equal(
      (await api(`/api/gallery?limit=20&${query}`)).body.items.some(
        (entry: MediaItem) => entry.jobId === jobId,
      ),
      listed,
      query,
    );
  // `before` keeps what was made by then.
  const older = async (before: string) =>
    (await api(`/api/gallery?limit=20&before=${before}`)).body.items.some(
      (entry: MediaItem) => entry.jobId === jobId,
    );
  assert.equal(await older("2000-01-01T00:00:00Z"), false);
  assert.equal(await older("2999-01-01T00:00:00Z"), true);

  const video = (models.body.profiles as Profile[]).find(
    (entry) => entry.id === "custom:test-video",
  );
  assert.ok(video);
  assert.ok(video.mediaInputs?.some(({ id }) => id === "start"));
  const reference = await api("/api/reference-assets/from-gallery", {
    method: "POST",
    body: { galleryItemId: item.id },
  });
  assert.ok(reference.body.asset?.id);
  const { session } = (await api("/api/sessions", { method: "POST", body: {} })).body;
  await api("/api/queue/pause", { method: "POST", body: {} });
  try {
    for (const rating of [null, "liked", "disliked"]) {
      await api("/api/gallery/favorite", { method: "POST", body: { ids: [item.id], rating } });
      const animation = await api(`/api/sessions/${session.id}/generations`, {
        method: "POST",
        body: {
          ...video.defaults,
          kind: "video",
          profileId: video.id,
          model: video.model,
          workflow: video.workflow,
          operation: "animate",
          prompt: "Fog drifts past the lighthouse.",
          parentItemId: item.id,
          referenceAssets: [{ assetId: reference.body.asset.id, slot: "start" }],
        },
      });
      assert.equal(animation.status, 202, JSON.stringify(animation.body));
      const source = await api(`/api/gallery/items/${encodeURIComponent(item.id)}`);
      assert.equal(source.body.item.rating ?? null, rating);
      await api(`/api/queue/${animation.body.jobId}/cancel`, { method: "POST", body: {} });
    }
  } finally {
    await api("/api/queue/resume", { method: "POST", body: {} });
  }
});

test("a generate request with no prompt is refused plainly", async () => {
  const models = await api("/api/models");
  const profile = (models.body.profiles as Profile[]).find(
    (item) => item.id === "custom:test-image",
  );
  assert.ok(profile);
  const refused = await api("/api/generate", {
    method: "POST",
    body: {
      ...profile.defaults,
      kind: "image",
      profileId: profile.id,
      model: profile.model,
      workflow: profile.workflow,
      prompt: "   ",
    },
  });
  assert.equal(refused.status, 400);
  assert.ok(refused.body.error);
});

test("the gallery's trash and other dot folders are never served, not even through ComfyUI", async () => {
  for (const route of ["view", "thumb"]) {
    for (const query of [
      "subfolder=.studio-trash%2Fbatch%2Ffiles%2Fstudio",
      "subfolder=studio%2F.hidden",
      "subfolder=studio&subfolder=.studio-trash",
    ]) {
      const response = await fetch(
        `${base}/comfy/${route}?filename=image_00001_.png&type=output&${query}`,
      );
      assert.equal(response.status, 404, `${route}?${query}`);
      assert.equal((await response.json()).error, "Not an output.");
    }
  }
});

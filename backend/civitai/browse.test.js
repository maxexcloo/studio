import assert from "node:assert/strict";
import test from "node:test";

import { findDirectRoute } from "../domain/direct-route.ts";
import { registerCivitaiBrowseRoutes } from "./browse.js";

const cdn = "https://image.civitai.com/key";
const censored = { userId: "viewer", authenticated: true, features: {} };
const uncensored = { ...censored, features: { uncensoredModels: true } };

function setup(reply) {
  const calls = [];
  let clock = 0;
  const app = { get() {} };
  registerCivitaiBrowseRoutes(app, {
    json: async (pathname) => {
      calls.push(pathname);
      return reply(pathname);
    },
    now: () => clock,
  });
  const get = (path, account = censored, query = {}) => {
    const { run, params } = findDirectRoute(app, "GET", path);
    return run(account, { params, query });
  };
  return { calls, get, wait: (ms) => (clock += ms) };
}

test("listings follow the account's Uncensored switch and filters, shared while fresh", async () => {
  const { calls, get, wait } = setup((pathname) =>
    pathname.startsWith("models")
      ? {
          items: [
            {
              id: 1,
              name: "Safe Style",
              type: "LORA",
              nsfw: false,
              creator: { username: "alice" },
              stats: { downloadCount: 5, thumbsUpCount: 2 },
              modelVersions: [
                {
                  baseModel: "Flux.1 D",
                  images: [
                    { url: `${cdn}/a/original=true/a.jpeg`, nsfwLevel: 8, type: "image" },
                    { url: `${cdn}/b/original=true/b.png`, nsfwLevel: 1, type: "image" },
                  ],
                },
              ],
            },
            { id: 2, name: "Explicit", nsfw: true, modelVersions: [] },
          ],
          metadata: { nextCursor: "40|2" },
        }
      : {
          items: [
            {
              id: 7,
              url: `${cdn}/v/original=true/v.mp4`,
              type: "video",
              browsingLevel: 1,
              username: "bob",
              meta: { prompt: "a fox <lora:fur:0.8>", steps: 20, Sampler: "Euler a" },
            },
            { id: 8, url: `${cdn}/x/original=true/x.jpeg`, browsingLevel: 8, meta: {} },
          ],
          metadata: {},
        },
  );
  const query = { query: "fox", tag: "furry", types: ["LORA", "LoCon"], baseModels: "Flux.1 D" };
  const models = await get("/api/civitai/models", censored, query);
  assert.equal(models.status, 200);
  assert.deepEqual(models.payload, {
    items: [
      {
        id: 1,
        name: "Safe Style",
        type: "LORA",
        creator: "alice",
        baseModel: "Flux.1 D",
        downloads: 5,
        likes: 2,
        mature: false,
        image: {
          url: `${cdn}/b/original=true/b.png`,
          thumbnailUrl: `${cdn}/b/width=450/b.png`,
          type: "image",
          width: 0,
          height: 0,
        },
      },
    ],
    nextCursor: "40|2",
  });
  const sent = new URLSearchParams(calls[0].split("?")[1]);
  assert.deepEqual(
    [sent.get("query"), sent.get("tag"), sent.getAll("types"), sent.getAll("baseModels")],
    ["fox", "furry", ["LORA", "LoCon"], ["Flux.1 D"]],
  );
  assert.equal(sent.get("nsfw"), "false");
  await get("/api/civitai/models", censored, query);
  assert.equal(calls.length, 1);
  wait(6 * 60_000);
  await get("/api/civitai/models", uncensored, query);
  assert.equal(new URLSearchParams(calls[1].split("?")[1]).get("nsfw"), "true");

  const images = await get("/api/civitai/images", censored, { cursor: "next" });
  const imageQuery = new URLSearchParams(calls[2].split("?")[1]);
  assert.deepEqual([imageQuery.get("cursor"), imageQuery.get("type")], ["next", "image"]);
  await get("/api/civitai/videos", censored, { username: "bob" });
  assert.match(calls[3], /^images\?.*type=video.*username=bob/);
  assert.deepEqual(
    images.payload.items.map(({ id, thumbnailUrl, recipe }) => [
      id,
      thumbnailUrl,
      recipe?.prompt,
      recipe?.settings.steps,
    ]),
    [[7, `${cdn}/v/anim=false,transcode=true,width=450/v.jpeg`, "a fox", 20]],
  );
  // Uncensored accounts also see mature images, which Civitai shows on civitai.red.
  assert.deepEqual(
    (await get("/api/civitai/images", uncensored)).payload.items.map(({ id, mature }) => [
      id,
      mature,
    ]),
    [
      [7, false],
      [8, true],
    ],
  );
  assert.equal((await get("/api/civitai/models", censored, { token: "x" })).status, 404);
  assert.equal((await get("/api/civitai/images", censored, { query: "fox" })).status, 404);
});

test("a censored account can't open an explicit model and a rate limit pauses requests", async () => {
  let limited = false;
  const { calls, get, wait } = setup((pathname) => {
    if (limited)
      throw Object.assign(new Error("Civitai is busy. Try again shortly."), { status: 429 });
    return {
      id: Number(pathname.split("/")[1]),
      name: "Model",
      type: "Checkpoint",
      nsfw: pathname === "models/9",
      description: "<p>Fine &amp; sharp</p><p>x</p>",
      modelVersions: [
        {
          id: 3,
          name: "v1",
          files: [{ name: "model.safetensors", type: "Model", sizeKB: 2 }],
          images: [],
        },
      ],
    };
  });
  const model = await get("/api/civitai/models/4");
  assert.equal(model.payload.model.description, "Fine & sharp\nx");
  assert.deepEqual(
    [model.payload.model.versions[0].installable, model.payload.model.versions[0].bytes],
    [true, 2048],
  );
  assert.equal((await get("/api/civitai/models/9")).status, 404);
  assert.equal((await get("/api/civitai/models/9", uncensored)).status, 200);
  limited = true;
  assert.equal((await get("/api/civitai/models/5")).status, 429);
  assert.equal((await get("/api/civitai/models/6")).status, 429);
  assert.equal(calls.length, 4);
  wait(31_000);
  limited = false;
  assert.equal((await get("/api/civitai/models/6")).status, 200);
});

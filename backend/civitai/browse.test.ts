import assert from "node:assert/strict";
import test from "node:test";

import type {
  CivitaiImage,
  CivitaiModel,
  CivitaiModelSummary,
} from "../../frontend/src/features/civitai/queries.ts";
import { type RouteAccount, type RouteRun, findDirectRoute } from "../domain/direct-route.ts";
import { temporaryFolder } from "../fixtures/temporary.ts";

process.env.STUDIO_DATA_DIR = temporaryFolder("studio-civitai-browse-");
const { registerCivitaiBrowseRoutes } = await import("./browse.ts");

const cdn = "https://image.civitai.com/key";
const censored = { userId: "viewer", role: "user", authenticated: true, features: {} };
const uncensored = { ...censored, features: { uncensoredModels: true } };

type Listing<T> = { items: T[]; nextCursor: string | null; installed?: T[] };
type BrowsePayload<P> = P extends "/api/civitai/models"
  ? Listing<CivitaiModelSummary>
  : P extends `/api/civitai/models/${string}`
    ? { model: CivitaiModel }
    : P extends "/api/civitai/images" | "/api/civitai/videos"
      ? Listing<CivitaiImage>
      : unknown;

function setup(
  reply: (pathname: string) => unknown,
  options: Parameters<typeof registerCivitaiBrowseRoutes>[1] = {},
) {
  const calls: string[] = [];
  let clock = 0;
  const app = { get() {} };
  registerCivitaiBrowseRoutes(app, {
    ...options,
    json: async (pathname) => {
      calls.push(pathname);
      return reply(pathname);
    },
    now: () => clock,
  });
  const get = <P extends string>(
    path: P,
    account: RouteAccount = censored,
    query: Parameters<RouteRun>[1]["query"] = {},
    method = "GET",
  ) => {
    const { run, params } = findDirectRoute(app, method, path)!;
    return run(account, { params, query }) as Promise<{
      status: number;
      payload: BrowsePayload<P>;
    }>;
  };
  return { calls, get, wait: (ms: number) => (clock += ms) };
}

test("Civitai recreation describes only still images visible to the account", async () => {
  const account = { ...censored, features: { promptAssistant: true } };
  const url = `${cdn}/example.jpeg`;
  const downloads: unknown[][] = [];
  const { calls, get } = setup(
    () => ({
      items: [
        { id: 1, url, type: "image", browsingLevel: 2 },
        { id: 2, url, type: "image", browsingLevel: 8 },
        { id: 3, url, type: "video", browsingLevel: 2 },
      ],
    }),
    {
      request: async (url, _init, options) => {
        downloads.push([url, options]);
        return new Response("image bytes", { headers: { "Content-Type": "image/jpeg" } });
      },
      describeImage: async (owner, { bytes, mime }) => {
        assert.equal(owner, account);
        assert.equal(bytes.toString(), "image bytes");
        assert.equal(mime, "image/jpeg");
        return { prompt: "A heron in ink wash", negative: "" };
      },
    },
  );
  const describe = (id: string | number, viewer: RouteAccount = account) =>
    get(`/api/civitai/images/${id}/describe`, viewer, {}, "POST");
  assert.equal((await describe(1, censored)).status, 403);
  assert.equal(calls.length, 0);
  for (const id of ["1e2", 2, 3, 4]) assert.equal((await describe(id)).status, 404);
  assert.deepEqual(downloads, []);
  assert.deepEqual(await describe(1), {
    status: 200,
    payload: { prompt: "A heron in ink wash", negative: "" },
  });
  assert.ok(calls.includes("images?imageId=1&browsingLevel=3"));
  assert.deepEqual(downloads, [[url, { media: true }]]);
});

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
              createdAt: "2026-11-20T18:30:00Z",
              stats: { commentCount: 0, heartCount: 14 },
              meta: {
                civitaiResources: [{ modelVersionId: 27, weight: 0 }],
                negativePrompt: "blurry",
                seed: "13374206912800322901",
                prompt: "a fox <lora:fur:0.8>",
                steps: 20,
                Sampler: "Euler a",
                fps: 24,
                frames: 120,
              },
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
    images.payload.items.map(({ id, thumbnailUrl, recipe, settings }) => [
      id,
      thumbnailUrl,
      recipe?.prompt,
      recipe?.settings.steps,
      settings,
    ]),
    [
      [
        7,
        `${cdn}/v/anim=false,transcode=true,width=450/v.jpeg`,
        "a fox",
        20,
        { fps: 24, frames: 120 },
      ],
    ],
  );
  const details = images.payload.items[0].metadata!;
  assert.equal(details.prompt, "a fox <lora:fur:0.8>");
  assert.equal(images.payload.items[0].recipe?.negative, "blurry");
  assert.equal(details.settings?.sampler, "Euler a");
  assert.equal(images.payload.items[0].recipe?.settings.seed, "13374206912800322901");
  assert.equal(details.createdAt, "2026-11-20T18:30:00Z");
  assert.equal(details.browsingLevel, 1);
  assert.equal(details.reactions.comments, 0);
  assert.equal(details.reactions.hearts, 14);
  assert.deepEqual(
    details.resources?.map(({ versionId, weight }) => [versionId, weight]),
    [[27, 0]],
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
      nsfwLevel: 2,
      stats: { downloadCount: 0, rating: 4.75, ratingCount: 8 },
      allowNoCredit: false,
      allowCommercialUse: ["Image"],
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
  assert.equal(model.payload.model.rating, 4.75);
  assert.equal(model.payload.model.downloads, 0);
  assert.equal(model.payload.model.permissions?.withoutCredit, false);
  assert.deepEqual(model.payload.model.permissions?.commercialUse, ["Image"]);
  assert.deepEqual(model.payload.model.versions[0].files, [
    { name: "model.safetensors", bytes: 2048 },
  ]);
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

test("model browsing pins installed models across remembered sorts and leaves discovery cursors alone", async () => {
  const model = { id: 4, name: "Owned Model", type: "Checkpoint", modelVersions: [{ id: 40 }] };
  const other = { id: 7, name: "Discovered Model", type: "Checkpoint" };
  const { get, calls } = setup(
    (pathname) => {
      if (pathname === "models/4") return model;
      const params = new URLSearchParams(pathname.split("?")[1]);
      if (params.has("ids")) {
        assert.equal(params.get("ids"), "4");
        return { items: [model] };
      }
      return { items: [other], metadata: { nextCursor: "opaque" } };
    },
    {
      installed: async () => ({ checkpoints: ["have.safetensors"] }),
      catalogue: () => ({
        "checkpoints/have.safetensors": {
          source: { provider: "civitai", modelId: 4, versionId: 40 },
        },
        "checkpoints/missing.safetensors": { source: { provider: "civitai", modelId: 5 } },
      }),
    },
  );
  const initial = await get("/api/civitai/models");
  assert.deepEqual(
    initial.payload.installed!.map(({ id, installed }) => [id, installed]),
    [[4, true]],
  );
  assert.deepEqual(
    initial.payload.items.map(({ id }) => id),
    [7],
  );
  assert.equal(initial.payload.nextCursor, "opaque");
  assert.equal(
    (await get("/api/civitai/models", censored, { cursor: "opaque" })).payload.installed,
    undefined,
  );
  assert.match(calls.at(-1)!, /cursor=opaque/);
  const remembered = await get("/api/civitai/models", censored, { sort: "Newest", period: "Week" });
  assert.deepEqual(
    remembered.payload.installed!.map(({ id, installed }) => [id, installed]),
    [[4, true]],
  );
  const pin = new URLSearchParams(calls.at(-1)!.split("?")[1]);
  assert.equal(pin.get("sort"), "Newest");
  assert.equal(pin.get("period"), "AllTime");
  assert.equal(
    (await get("/api/civitai/models", censored, { query: "Other Model" })).payload.installed,
    undefined,
  );
  assert.equal((await get("/api/civitai/models/4")).payload.model.versions[0].installed, true);
});

test("rating filters narrow Civitai responses within account access and keep the cursor", async () => {
  const model = { id: 4, name: "Mixed Model", nsfw: true, nsfwLevel: 12, modelVersions: [] };
  const safe = { id: 5, name: "Safe Model", nsfwLevel: 3, modelVersions: [] };
  const { get, calls } = setup((pathname) => ({
    items: pathname.startsWith("models")
      ? [model, safe]
      : [
          { id: 7, browsingLevel: 2, tags: [{ id: 11, name: "sea" }] },
          { id: 8, browsingLevel: 8 },
          { id: 9, browsingLevel: 32 },
        ],
    metadata: { nextCursor: "next" },
  }));
  const mixed = await get("/api/civitai/models", uncensored, { rating: "4" });
  assert.deepEqual(
    mixed.payload.items.map(({ id }) => id),
    [4],
  );
  assert.equal(mixed.payload.nextCursor, "next");
  const restricted = await get("/api/civitai/models", censored, { rating: "4" });
  assert.deepEqual(restricted.payload, { items: [], nextCursor: null });
  const images = await get("/api/civitai/images", censored, { rating: ["2", "8"], tagId: "11" });
  const query = new URLSearchParams(calls.at(-1)!.split("?")[1]);
  assert.deepEqual(
    [query.get("browsingLevel"), query.get("tags"), query.get("withTags")],
    ["2", "11", "true"],
  );
  assert.deepEqual(
    images.payload.items.map(({ id, tags }) => [id, tags]),
    [[7, [{ id: 11, name: "sea" }]]],
  );
  assert.equal(images.payload.nextCursor, "next");
});

test("Civitai model samples keep the selected rating and the account's content limits", async () => {
  const { get } = setup(() => ({
    id: 4,
    name: "Model",
    modelVersions: [
      {
        id: 42,
        images: [
          { url: `${cdn}/pg.jpg`, nsfwLevel: 1 },
          { url: `${cdn}/pg-13.jpg`, nsfwLevel: 2 },
          { url: `${cdn}/x.jpg`, nsfwLevel: 8 },
        ],
      },
    ],
  }));
  const path = "/api/civitai/models/4";
  const summaries = async (account: RouteAccount, rating?: string | string[]) => {
    const { payload } = await get(path, account, rating ? { rating } : {});
    return [payload.model.image?.url, payload.model.versions[0].images.map(({ url }) => url)];
  };
  assert.deepEqual(await summaries(uncensored, "8"), [`${cdn}/x.jpg`, [`${cdn}/x.jpg`]]);
  assert.deepEqual(await summaries(uncensored, "1"), [`${cdn}/pg.jpg`, [`${cdn}/pg.jpg`]]);
  assert.deepEqual(await summaries(censored, ["2", "8"]), [
    `${cdn}/pg-13.jpg`,
    [`${cdn}/pg-13.jpg`],
  ]);
  assert.deepEqual(await summaries(censored, "8"), [undefined, []]);
  assert.deepEqual(await summaries(censored), [
    `${cdn}/pg.jpg`,
    [`${cdn}/pg.jpg`, `${cdn}/pg-13.jpg`],
  ]);
});

test("Civitai version details provide model links and respect account visibility", async () => {
  const { calls, get } = setup((path) => {
    const id = Number(path.split("/").at(-1));
    return {
      id,
      modelId: 7,
      name: "v2",
      baseModel: "Flux.1 D",
      model: { name: "Ink Wash", type: "LORA", nsfw: id === 2 },
      files: [{ name: "model.safetensors", sizeKB: 2 }],
    };
  });
  assert.deepEqual(await get("/api/civitai/model-versions/1"), {
    status: 200,
    payload: {
      version: {
        id: 1,
        modelId: 7,
        name: "v2",
        baseModel: "Flux.1 D",
        model: "Ink Wash",
        type: "LORA",
        mature: false,
      },
    },
  });
  await get("/api/civitai/model-versions/1");
  assert.deepEqual(calls, ["model-versions/1"]);
  assert.equal((await get("/api/civitai/model-versions/2")).status, 404);
  assert.equal((await get("/api/civitai/model-versions/2", uncensored)).status, 200);
});

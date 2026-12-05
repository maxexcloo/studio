// Stands in for Civitai's and Reddit's APIs, which the fake Radiance doesn't
// provide, so browser specs never call a real provider. Civitai's media lives on an https host the
// specs fulfil in the browser; Reddit's media is served here, its API's own host.
import { once } from "node:events";
import { type ServerResponse, createServer } from "node:http";

import { solidPng } from "./fixtures";

export const civitaiMedia = "https://image.civitai.test";

const json = (response: ServerResponse, body: unknown, status = 200) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};

const version = {
  id: 70,
  name: "v2",
  baseModel: "Flux.1 D",
  publishedAt: "2026-11-01T00:00:00Z",
  trainedWords: ["inkwash"],
  files: [
    {
      id: 700,
      name: "ink-wash.safetensors",
      type: "Model",
      sizeKB: 2441.40625,
      primary: true,
      hashes: {},
    },
  ],
  images: [{ url: `${civitaiMedia}/sample.png`, nsfwLevel: 1, width: 512, height: 640 }],
};
const model = {
  id: 7,
  name: "Ink Wash",
  type: "LORA",
  nsfw: false,
  description: "<p>Soft ink washes.</p>",
  tags: ["style"],
  creator: { username: "painter" },
  stats: { downloadCount: 1200, thumbsUpCount: 80, rating: 4.8, ratingCount: 12 },
  allowNoCredit: true,
  allowCommercialUse: ["Image"],
  modelVersions: [version],
};
const image = (id: number, type: "image" | "video", prompt?: string) => ({
  id,
  url: `${civitaiMedia}/${id}.${type === "video" ? "mp4" : "png"}`,
  type,
  width: 512,
  height: 640,
  nsfwLevel: "None",
  username: "painter",
  createdAt: "2026-11-02T00:00:00Z",
  meta: prompt ? { prompt, negativePrompt: "", steps: 20, Model: "Flux.1 D" } : null,
});

function civitai(path: string, query: URLSearchParams, response: ServerResponse) {
  if (path === "/enums") return json(response, { ActiveBaseModel: ["Flux.1 D", "SDXL 1.0"] });
  if (path === "/models") return json(response, { items: [model], metadata: {} });
  if (path === "/models/7") return json(response, model);
  if (path === "/model-versions/70")
    return json(response, { ...version, modelId: 7, model: { name: "Ink Wash", type: "LORA" } });
  if (path === "/images") {
    const id = Number(query.get("imageId"));
    const items =
      query.get("type") === "video"
        ? [image(10, "video", "a heron in ink wash")]
        : [image(9, "image", "a heron in ink wash"), image(11, "image")];
    return json(response, {
      items: id ? items.filter((item) => item.id === id) : items,
      metadata: {},
    });
  }
  json(response, { error: "Not found" }, 404);
}

function redditPost(origin: string, id: string, title: string, images: number) {
  const media = Array.from({ length: images }, (_, index) => `m${index}`);
  return {
    id,
    title,
    author: "heronwatcher",
    subreddit: "birds",
    permalink: `/r/birds/comments/${id}/`,
    over_18: false,
    created_utc: 1_796_000_000,
    ...(images === 1
      ? { url_overridden_by_dest: `${origin}/media/${id}-0.png` }
      : {
          gallery_data: { items: media.map((media_id) => ({ media_id })) },
          media_metadata: Object.fromEntries(
            media.map((name, index) => [
              name,
              { status: "valid", s: { u: `${origin}/media/${id}-${index}.png`, x: 8, y: 8 } },
            ]),
          ),
        }),
  };
}

function reddit(origin: string, path: string, response: ServerResponse) {
  const posts = [
    redditPost(origin, "heron1", "A heron at dawn", 1),
    redditPost(origin, "flock2", "A flock over the bay", 2),
  ];
  const listing = (children: unknown[]) =>
    json(response, { data: { after: "", children: children.map((data) => ({ data })) } });
  if (path.startsWith("/media/")) {
    response.writeHead(200, { "content-type": "image/png" });
    return response.end(solidPng(8, 8, [70, 110, 160]));
  }
  if (path === "/r/closedbirds/about.json") return json(response, { reason: "private" }, 403);
  if (/^\/r\/\w+\/about\.json$/.test(path))
    return json(response, { kind: "t5", data: { subreddit_type: "public" } });
  if (/^\/comments\/(\w+)\.json$/.test(path)) {
    const post = posts.find(({ id }) => path === `/comments/${id}.json`);
    return post
      ? json(response, [{ data: { children: [{ data: post }] } }])
      : json(response, { error: 404 }, 404);
  }
  if (path.endsWith("search.json")) return listing(posts.slice(0, 1));
  if (/^\/(r|user)\//.test(path)) return listing(posts);
  json(response, { error: 404 }, 404);
}

/** Starts the stand-in; its routes are `/civitai` and `/reddit` under the address. */
export async function startUpstream() {
  const server = createServer((request, response) => {
    const url = new URL(request.url!, "http://upstream.invalid");
    const [, service, ...rest] = url.pathname.split("/");
    const path = `/${rest.join("/")}`;
    if (service === "civitai") return civitai(path, url.searchParams, response);
    if (service === "reddit") return reddit(`${origin}/reddit`, path, response);
    json(response, { error: "Not found" }, 404);
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as { port: number };
  const origin = `http://127.0.0.1:${port}`;
  return { origin, close: () => server.close() };
}

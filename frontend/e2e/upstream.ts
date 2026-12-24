// Stands in for Civitai's API and the cloud gateway, which the fake Radiance doesn't provide, so browser specs never call
// a real provider. Civitai's media lives on an https host the specs fulfil in the browser.
import { once } from "node:events";
import { type ServerResponse, createServer } from "node:http";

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
  images: [
    {
      url: `${civitaiMedia}/9.png`,
      nsfwLevel: 1,
      width: 512,
      height: 640,
      hasPositivePrompt: true,
    },
  ],
};
const model = {
  id: 7,
  name: "Ink Wash",
  type: "LORA",
  nsfw: false,
  description: "<p>Soft ink washes.</p>",
  tags: ["style"],
  creator: { username: "painter" },
  stats: { downloadCount: 1200, thumbsUpCount: 80 },
  allowNoCredit: false,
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
  meta: prompt
    ? {
        prompt,
        negativePrompt: "blurry",
        steps: 20,
        Model: "inkpunk_v3",
        civitaiResources: [{ type: "lora", modelVersionId: 70, weight: 0.8 }],
      }
    : null,
});

function civitai(path: string, query: URLSearchParams, response: ServerResponse) {
  if (path === "/enums") return json(response, { ActiveBaseModel: ["Flux.1 D", "SDXL 1.0"] });
  // An account's own key names it, and it has no collections yet.
  if (path === "/me") return json(response, { id: 1, username: "painter" });
  if (path === "/trpc/collection.getAllUser")
    return json(response, { result: { data: { json: [] } } });
  if (path === "/models") return json(response, { items: [model], metadata: {} });
  // Creators match by part of their name.
  if (path === "/creators")
    return json(response, {
      items: [
        { username: "painter", modelCount: 12 },
        { username: "painterly", modelCount: 3 },
      ].filter((c) => c.username.includes((query.get("query") ?? "").toLowerCase())),
    });
  if (path === "/models/7") return json(response, model);
  if (path === "/model-versions/70")
    return json(response, { ...version, modelId: 7, model: { name: "Ink Wash", type: "LORA" } });
  if (path === "/images" && query.get("username") === "prolific") {
    // Three pages of thirty, for scrolling.
    const page = Number(query.get("cursor") || 0);
    return json(response, {
      items: Array.from({ length: 30 }, (_, index) => image(1000 + page * 30 + index, "image")),
      metadata: page < 2 ? { nextCursor: String(page + 1) } : {},
    });
  }
  if (path === "/images") {
    const ids = (query.get("ids") ?? query.get("imageId") ?? "").split(",").map(Number);
    const all = [
      image(9, "image", "a heron in ink wash"),
      image(10, "video", "a heron in ink wash"),
      image(11, "image"),
    ];
    return json(response, {
      items: all.filter((item) =>
        ids[0] ? ids.includes(item.id) : item.type === query.get("type"),
      ),
      metadata: {},
    });
  }
  json(response, { error: "Not found" }, 404);
}

/** The cloud gateway lists a Grok image and video model and never answers a generation, so a cloud job runs until cancelled and nothing is made. */
function cloud(path: string, response: ServerResponse) {
  if (path === "/v1/models")
    return json(response, {
      data: [{ id: "grok-imagine-image-2.0" }, { id: "grok-imagine-video-1.5-lite" }],
    });
}

/** Starts the stand-in; its routes are `/civitai` and `/cloud` under the address. */
export async function startUpstream() {
  const server = createServer((request, response) => {
    const url = new URL(request.url!, "http://upstream.invalid");
    const [, service, ...rest] = url.pathname.split("/");
    const path = `/${rest.join("/")}`;
    if (service === "civitai") return civitai(path, url.searchParams, response);
    if (service === "cloud") return cloud(path, response);
    json(response, { error: "Not found" }, 404);
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as { port: number };
  const origin = `http://127.0.0.1:${port}`;
  return { origin, close: () => (server.closeAllConnections(), server.close()) };
}

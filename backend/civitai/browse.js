import { civitaiPage } from "../../shared/civitai.ts";
import { mayUseFeature } from "../account-policy.js";
import { directRoute } from "../domain/direct-route.ts";
import { localRefusal } from "../route-access.js";
import { civitaiJson } from "./access.js";
import { civitaiFolder, civitaiModelFiles, imagePreset } from "./import.js";

/**
 * Browse Civitai (frontend features/civitai): its public models, images and videos through Civitai's API,
 * with the deployment's token kept here. Content follows the account's Uncensored switch, answers
 * are shared briefly between accounts, and a rate limit pauses every request until it passes.
 */
const cacheFor = 5 * 60_000;
const cacheSize = 500;
const pauseFor = 30_000;
const pageSize = 40;
const answerLimit = 32 * 1024 * 1024;

/** Civitai's picture at tile size; a video's first frame. */
function thumbnail(url, type) {
  const size = type === "video" ? "anim=false,transcode=true,width=450" : "width=450";
  return String(url || "").replace(
    /\/(?:original=true|width=\d+)[^/]*\/([^/]+?)(\.\w+)?$/,
    (_, name, extension = "") => `/${size}/${name}${type === "video" ? ".jpeg" : extension}`,
  );
}

/** Image levels run PG 1, PG-13 2, R 4, X 8, XXX 16; censored accounts see PG and PG-13. */
const safeLevel = (level) => level === "None" || level === "Soft" || (level >= 1 && level <= 2);

const picture = (image) => ({
  url: image.url,
  thumbnailUrl: thumbnail(image.url, image.type),
  type: image.type === "video" ? "video" : "image",
  width: image.width || 0,
  height: image.height || 0,
});

function plainText(html) {
  return String(html || "")
    .replace(/<(?:br|\/p|\/li|\/h\d)\b[^>]*>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(
      /&(amp|lt|gt|quot|#39|nbsp);/g,
      (_, entity) =>
        ({
          amp: "&",
          lt: "<",
          gt: ">",
          quot: '"',
          "#39": "'",
          nbsp: " ",
        })[entity],
    )
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, 4000);
}

function modelSummary(model, uncensored) {
  const version = model.modelVersions?.[0];
  const image = version?.images?.find((image) => uncensored || safeLevel(image.nsfwLevel));
  return {
    id: model.id,
    name: String(model.name || ""),
    type: String(model.type || ""),
    creator: String(model.creator?.username || ""),
    baseModel: String(version?.baseModel || ""),
    downloads: model.stats?.downloadCount || 0,
    likes: model.stats?.thumbsUpCount || 0,
    // Civitai shows mature work on civitai.red.
    mature: Boolean(model.nsfw),
    ...(image && { image: picture(image) }),
  };
}

function modelDetail(model, uncensored) {
  return {
    ...modelSummary(model, uncensored),
    description: plainText(model.description),
    tags: (Array.isArray(model.tags) ? model.tags : []).map(String).slice(0, 20),
    versions: (model.modelVersions || []).map((version) => {
      const typed = { ...version, model: { type: model.type } };
      const files = civitaiModelFiles(typed);
      return {
        id: version.id,
        name: String(version.name || ""),
        baseModel: String(version.baseModel || ""),
        publishedAt: version.publishedAt || "",
        trainedWords: (version.trainedWords || []).map(String).slice(0, 30),
        bytes: Math.round((files[0]?.sizeKB || 0) * 1024),
        installable: files.some((file) => civitaiFolder(typed, file)),
        images: (version.images || [])
          .filter((image) => uncensored || safeLevel(image.nsfwLevel))
          .slice(0, 20)
          .map(picture),
      };
    }),
  };
}

function imageItem(image) {
  let recipe = null;
  try {
    const preset = imagePreset(image);
    if (preset.prompt)
      recipe = {
        prompt: preset.prompt,
        negative: preset.negative,
        settings: preset.settings,
        warnings: preset.warnings,
      };
  } catch {
    /* An image without readable settings can still be imported. */
  }
  return {
    id: image.id,
    ...picture(image),
    creator: String(image.username || ""),
    baseModel: String(image.baseModel || ""),
    likes: (image.stats?.likeCount || 0) + (image.stats?.heartCount || 0),
    mature: !safeLevel(image.browsingLevel ?? image.nsfwLevel),
    recipe,
  };
}

/** The Civitai API path for a page of models or images, with the account's content level. */
function listingPath(page, cursor, uncensored) {
  const params = new URLSearchParams({ limit: String(pageSize), sort: page.sort });
  params.set("period", page.period);
  if (page.view === "models") {
    if (page.query) params.set("query", page.query);
    if (page.tag) params.set("tag", page.tag);
    for (const type of page.types) params.append("types", type);
    params.set("nsfw", String(uncensored));
  } else {
    if (page.modelVersionId) params.set("modelVersionId", String(page.modelVersionId));
    params.set("nsfw", uncensored ? "X" : "Soft");
    params.set("type", page.view === "videos" ? "video" : "image");
    params.set("withMeta", "true");
  }
  for (const name of page.baseModels) params.append("baseModels", name);
  if (page.username) params.set("username", page.username);
  if (cursor) params.set("cursor", cursor);
  return `${page.view === "models" ? "models" : "images"}?${params}`;
}

/** Express's query as a search string, repeated keys included. */
function searchOf(query) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query || {}))
    for (const item of [value].flat()) params.append(key, String(item));
  return params;
}

export function registerCivitaiBrowseRoutes(app, { json = civitaiJson, now = Date.now } = {}) {
  const cache = new Map();
  let pausedUntil = 0;
  /**
   * One request per answer while it's fresh, shared by everyone asking. The cache keeps the
   * trimmed answer `read` makes of Civitai's, which runs to megabytes.
   */
  function cached(key, pathname, read) {
    const hit = cache.get(key);
    if (hit && hit.expires > now()) return hit.value;
    if (now() < pausedUntil)
      return Promise.reject(
        Object.assign(new Error("Civitai is busy. Try again shortly."), { status: 429 }),
      );
    const value = json(pathname, { limit: answerLimit })
      .then(read)
      .catch((error) => {
        cache.delete(key);
        if (error.status === 429) pausedUntil = now() + pauseFor;
        throw error;
      });
    cache.delete(key);
    cache.set(key, { value, expires: now() + cacheFor });
    if (cache.size > cacheSize) cache.delete(cache.keys().next().value);
    return value;
  }
  const answer = (run) => async (account, input) => {
    const refused = account ? null : localRefusal(account);
    if (refused) return refused;
    const uncensored = !account || mayUseFeature(account, "uncensoredModels");
    try {
      return { status: 200, payload: await run(input, uncensored) };
    } catch (error) {
      const status = error.status === 429 ? 429 : error.status === 404 ? 404 : 502;
      return { status, payload: { ok: false, error: error.message } };
    }
  };
  const unavailable = () =>
    Object.assign(new Error("That Civitai resource is unavailable."), { status: 404 });

  directRoute(
    app,
    "GET",
    "/api/civitai/enums",
    answer(() =>
      cached("enums", "enums", (enums) => ({
        baseModels: (enums.ActiveBaseModel || []).map(String),
      })),
    ),
  );
  for (const view of ["models", "images", "videos"])
    directRoute(
      app,
      "GET",
      `/api/civitai/${view}`,
      answer(async ({ query }, uncensored) => {
        const params = searchOf(query);
        const cursor = params.get("cursor") || "";
        params.delete("cursor");
        const page = civitaiPage(`/${view}${params.size ? `?${params}` : ""}`);
        if (!page || cursor.length > 200)
          throw Object.assign(new Error("Choose valid Civitai filters."), { status: 404 });
        const pathname = listingPath(page, cursor, uncensored);
        return cached(pathname, pathname, (result) => {
          const items = (result.items || []).filter((item) =>
            view === "models"
              ? uncensored || !item.nsfw
              : uncensored || safeLevel(item.browsingLevel ?? item.nsfwLevel),
          );
          return {
            items:
              view === "models"
                ? items.map((model) => modelSummary(model, uncensored))
                : items.map(imageItem),
            nextCursor: result.metadata?.nextCursor ? String(result.metadata.nextCursor) : null,
          };
        });
      }),
    );
  directRoute(
    app,
    "GET",
    "/api/civitai/models/:id",
    answer(async ({ params }, uncensored) => {
      const page = civitaiPage(`/models/${params.id}`);
      if (page?.view !== "model") throw unavailable();
      const pathname = `models/${page.id}`;
      return cached(`${pathname} ${uncensored}`, pathname, (model) => {
        if (!uncensored && model.nsfw) throw unavailable();
        return { model: modelDetail(model, uncensored) };
      });
    }),
  );
}

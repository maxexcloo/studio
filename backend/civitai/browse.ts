import {
  type CivitaiPage,
  type CivitaiSearch,
  civitaiPage,
  civitaiRatingMask,
  isCivitaiHost,
} from "../../shared/civitai.ts";
import { mayUseFeature } from "../account/account-policy.ts";
import { type RouteAccount, type RouteRun, directRoute, failure } from "../domain/direct-route.ts";
import { localRefusal } from "../http/route-access.ts";
import {
  type describeExternalImage,
  maxImageBytes,
  promptAssistantOff,
} from "../prompting/assistant-routes.ts";
import { civitaiFetch, civitaiJson, limitedBody } from "./access.ts";
import {
  type CivitaiSourceImage,
  type CivitaiVersion,
  civitaiFolder,
  civitaiModelFiles,
  civitaiVideoSettings,
  imagePreset,
} from "./import.ts";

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
const installedLimit = 20;

type CivitaiImage = CivitaiSourceImage & {
  url: string;
  browsingLevel?: string | number;
  nsfwLevel?: string | number;
  createdAt?: string;
  stats?: {
    commentCount?: number;
    cryCount?: number;
    dislikeCount?: number;
    heartCount?: number;
    laughCount?: number;
    likeCount?: number;
  };
  tags?: { id: number; name: string }[];
};
type CivitaiModel = {
  id: number;
  name?: string;
  type?: string;
  creator?: { username?: string };
  stats?: { downloadCount?: number; rating?: number; ratingCount?: number; thumbsUpCount?: number };
  allowCommercialUse?: string[] | string;
  allowDerivatives?: boolean;
  allowDifferentLicense?: boolean;
  allowNoCredit?: boolean;
  license?: string;
  nsfw?: boolean;
  nsfwLevel?: number;
  description?: string;
  tags?: string[];
  modelVersions?: (CivitaiVersion & { publishedAt?: string; images?: CivitaiImage[] })[];
};
type CatalogueEntry = {
  hidden?: boolean;
  uncensored?: boolean | null;
  links?: { civitaiCom?: string; civitaiRed?: string };
  source?: { provider?: string; modelId?: string | number; versionId?: string | number } | null;
};
type InstalledFiles = Record<string, string[]>;
type Catalogue = Record<string, CatalogueEntry>;
type Listing<Item> = { items?: Item[] | null; metadata?: { nextCursor?: string } };
type RouteInput = Parameters<RouteRun>[1];
type DescribeImage = (
  account: RouteAccount,
  image: Parameters<typeof describeExternalImage>[2],
) => ReturnType<typeof describeExternalImage>;
type BrowseOptions = {
  json?: typeof civitaiJson;
  now?: () => number;
  installed?: () => Promise<InstalledFiles>;
  catalogue?: () => Catalogue;
  describeImage?: DescribeImage;
  request?: typeof civitaiFetch;
};
type BrowseError = Error & { status?: number };

/** Civitai's picture at tile size; a video's first frame. */
function thumbnail(url: string, type?: string) {
  const size = type === "video" ? "anim=false,transcode=true,width=450" : "width=450";
  return String(url || "").replace(
    /\/(?:original=true|width=\d+)[^/]*\/([^/]+?)(\.\w+)?$/,
    (_, name, extension = "") => `/${size}/${name}${type === "video" ? ".jpeg" : extension}`,
  );
}

/** Image levels run PG 1, PG-13 2, R 4, X 8, XXX 16; censored accounts see PG and PG-13. */
const legacyLevels: Record<string, number> = { None: 1, Soft: 2, Mature: 4, X: 24 };
const mediaLevel = (image: CivitaiImage) =>
  Number(image.browsingLevel || image.nsfwLevel) || legacyLevels[String(image.nsfwLevel)] || 0;
const matchesMediaRating = (image: CivitaiImage, mask: number) => {
  const level = mediaLevel(image);
  return level > 0 && (level & mask) === level;
};
const safeLevel = (image: CivitaiImage) => matchesMediaRating(image, civitaiRatingMask(false));
const modelPreviewAllowed = (image: CivitaiImage, uncensored: boolean, ratings?: number) =>
  ratings === undefined ? uncensored || safeLevel(image) : matchesMediaRating(image, ratings);
const selectedRatings = (page: CivitaiPage, uncensored: boolean) =>
  page.ratings.length
    ? page.ratings.reduce((mask, rating) => mask | Number(rating), 0) &
      civitaiRatingMask(uncensored)
    : undefined;

function installedModels(files: InstalledFiles, entries: Catalogue, uncensored: boolean) {
  const models = new Map<number, Set<number>>();
  for (const [folder, names] of Object.entries(files)) {
    const catalogueFolder = folder === "unet" ? "diffusion_models" : folder;
    if (!["checkpoints", "diffusion_models", "loras", "vae"].includes(catalogueFolder)) continue;
    for (const file of names) {
      const entry = entries[`${folder}/${file}`] || entries[`${catalogueFolder}/${file}`];
      if (!entry || entry.hidden || (!uncensored && entry.uncensored)) continue;
      const url = URL.parse(entry.links?.civitaiCom || entry.links?.civitaiRed || "");
      const linked =
        url && isCivitaiHost(url.hostname) ? /^\/models\/(\d+)(?:\/|$)/.exec(url.pathname) : null;
      const source = entry.source?.provider === "civitai" ? entry.source : undefined;
      const modelId = Number(source?.modelId || linked?.[1]);
      const versionId = Number(
        source?.versionId || (linked && url?.searchParams.get("modelVersionId")),
      );
      if (!Number.isSafeInteger(modelId) || modelId <= 0) continue;
      const versions = models.get(modelId) ?? new Set<number>();
      if (Number.isSafeInteger(versionId) && versionId > 0) versions.add(versionId);
      models.set(modelId, versions);
    }
  }
  return models;
}

const asText = (value: unknown, limit = 200) =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, limit) : undefined;
const asNumber = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;
const asBoolean = (value: unknown) => (typeof value === "boolean" ? value : undefined);
const asDate = (value: unknown) =>
  typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : undefined;

const picture = (image: CivitaiImage) => ({
  url: image.url,
  thumbnailUrl: thumbnail(image.url, image.type),
  type: image.type === "video" ? "video" : "image",
  width: image.width || 0,
  height: image.height || 0,
  ...(image.type === "video" && { settings: civitaiVideoSettings(image) }),
});

function plainText(html?: string) {
  return String(html || "")
    .replace(/<(?:br|\/p|\/li|\/h\d)\b[^>]*>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(
      /&(amp|lt|gt|quot|#39|nbsp);/g,
      (_, entity: string) =>
        (
          {
            amp: "&",
            lt: "<",
            gt: ">",
            quot: '"',
            "#39": "'",
            nbsp: " ",
          } as Record<string, string>
        )[entity],
    )
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, 4000);
}

function modelSummary(model: CivitaiModel, uncensored: boolean, ratings?: number) {
  const version = model.modelVersions?.[0];
  const image = version?.images?.find((image) => modelPreviewAllowed(image, uncensored, ratings));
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

function modelDetail(model: CivitaiModel, uncensored: boolean, ratings?: number) {
  return {
    ...modelSummary(model, uncensored, ratings),
    description: plainText(model.description),
    tags: (Array.isArray(model.tags) ? model.tags : []).map(String).slice(0, 20),
    downloads: asNumber(model.stats?.downloadCount),
    likes: asNumber(model.stats?.thumbsUpCount),
    rating: asNumber(model.stats?.rating),
    ratingCount: asNumber(model.stats?.ratingCount),
    browsingLevel: asNumber(model.nsfwLevel),
    permissions: {
      license: asText(model.license),
      commercialUse: (Array.isArray(model.allowCommercialUse)
        ? model.allowCommercialUse
        : [model.allowCommercialUse]
      ).flatMap((value) => asText(value) ?? []),
      derivatives: asBoolean(model.allowDerivatives),
      differentLicence: asBoolean(model.allowDifferentLicense),
      withoutCredit: asBoolean(model.allowNoCredit),
    },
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
        files: (version.files || []).flatMap(({ name, sizeKB }) =>
          asText(name) && typeof sizeKB === "number" && Number.isFinite(sizeKB) && sizeKB >= 0
            ? [{ name, bytes: Math.round(sizeKB * 1024) }]
            : [],
        ),
        installable: files.some((file) => civitaiFolder(typed, file)),
        images: (version.images || [])
          .filter((image) => modelPreviewAllowed(image, uncensored, ratings))
          .slice(0, 20)
          .map(picture),
      };
    }),
  };
}

function imageItem(image: CivitaiImage) {
  let preset: ReturnType<typeof imagePreset> | undefined;
  try {
    preset = imagePreset(image);
  } catch {
    /* An image without readable settings can still be imported. */
  }
  const meta = preset?.sourceMetadata;
  const rawSampler = asText(meta?.sampler ?? meta?.Sampler);
  const rawPrompt = asText(meta?.prompt, 50000);
  const stats = image.stats;
  return {
    id: image.id,
    ...picture(image),
    creator: String(image.username || ""),
    baseModel: String(image.baseModel || ""),
    likes: (image.stats?.likeCount || 0) + (image.stats?.heartCount || 0),
    mature: !safeLevel(image),
    ...(Array.isArray(image.tags) && {
      tags: image.tags.filter(
        ({ id, name }) => Number.isSafeInteger(id) && id > 0 && typeof name === "string",
      ),
    }),
    metadata: {
      createdAt: asDate(image.createdAt),
      browsingLevel: mediaLevel(image) || undefined,
      reactions: {
        comments: asNumber(stats?.commentCount),
        cries: asNumber(stats?.cryCount),
        dislikes: asNumber(stats?.dislikeCount),
        hearts: asNumber(stats?.heartCount),
        laughs: asNumber(stats?.laughCount),
        likes: asNumber(stats?.likeCount),
      },
      model: asText(meta?.Model ?? meta?.model),
      prompt: rawPrompt !== preset?.prompt ? rawPrompt : undefined,
      negative: !preset?.prompt ? asText(meta?.negativePrompt, 50000) : undefined,
      settings: preset && {
        ...(!preset.prompt && preset.settings),
        ...(rawSampler && { sampler: rawSampler }),
      },
      resources: preset?.resources.map(({ versionId, name, type, hash, weight }) => ({
        versionId: typeof versionId === "number" ? versionId : undefined,
        name,
        type,
        hash,
        weight,
      })),
    },
    recipe: preset?.prompt
      ? {
          prompt: preset.prompt,
          negative: preset.negative,
          settings: preset.settings,
          warnings: preset.warnings,
        }
      : null,
  };
}

/** The Civitai API path for a page of models or images, with the account's content level. */
function listingPath(page: CivitaiSearch, cursor: string, uncensored: boolean, ratings?: number) {
  const params = new URLSearchParams({ limit: String(pageSize), sort: page.sort });
  params.set("period", page.period);
  if (page.view === "models") {
    if (page.query) params.set("query", page.query);
    if (page.tag) params.set("tag", page.tag);
    for (const type of page.types) params.append("types", type);
    params.set(
      "nsfw",
      String(uncensored && (!ratings || Boolean(ratings & ~civitaiRatingMask(false)))),
    );
  } else {
    if (page.modelVersionId) params.set("modelVersionId", String(page.modelVersionId));
    if (ratings) params.set("browsingLevel", String(ratings));
    else params.set("nsfw", uncensored ? "X" : "Soft");
    if (page.tagId) params.set("tags", String(page.tagId));
    params.set("withTags", "true");
    params.set("type", page.view === "videos" ? "video" : "image");
    params.set("withMeta", "true");
  }
  for (const name of page.baseModels) params.append("baseModels", name);
  if (page.username) params.set("username", page.username);
  if (cursor) params.set("cursor", cursor);
  return `${page.view === "models" ? "models" : "images"}?${params}`;
}

/** Express's query as a search string, repeated keys included. */
function searchOf(query: RouteInput["query"]) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query || {}))
    for (const item of [value].flat()) params.append(key, String(item));
  return params;
}

export function registerCivitaiBrowseRoutes(
  app: object,
  {
    json = civitaiJson,
    now = Date.now,
    installed = async () => ({}),
    catalogue = () => ({}),
    describeImage,
    request = civitaiFetch,
  }: BrowseOptions = {},
) {
  const cache = new Map<string, { value: Promise<unknown>; expires: number }>();
  let pausedUntil = 0;
  /**
   * One request per answer while it's fresh, shared by everyone asking. The cache keeps the
   * trimmed answer `read` makes of Civitai's, which runs to megabytes.
   */
  function cached<Raw, Value>(
    key: string,
    pathname: string,
    read: (result: Raw) => Value,
  ): Promise<Value> {
    const hit = cache.get(key);
    if (hit && hit.expires > now()) return hit.value as Promise<Value>;
    if (now() < pausedUntil)
      return Promise.reject(
        Object.assign(new Error("Civitai is busy. Try again shortly."), { status: 429 }),
      );
    const value = json(pathname, { limit: answerLimit })
      .then((result) => read(result as Raw))
      .catch((error) => {
        cache.delete(key);
        if ((error as BrowseError | null)?.status === 429) pausedUntil = now() + pauseFor;
        throw error;
      });
    cache.delete(key);
    cache.set(key, { value, expires: now() + cacheFor });
    if (cache.size > cacheSize) cache.delete(cache.keys().next().value!);
    return value;
  }
  const answer =
    (
      run: (
        input: RouteInput,
        uncensored: boolean,
        account: RouteAccount,
      ) => Promise<Record<string, unknown>>,
      statuses = [404, 429],
    ): RouteRun =>
    async (account, input) => {
      const refused = account ? null : localRefusal(account);
      if (refused) return refused;
      const uncensored = !account || mayUseFeature(account, "uncensoredModels");
      try {
        return { status: 200, payload: await run(input, uncensored, account) };
      } catch (error) {
        const code = (error as BrowseError | null)?.status;
        const status = code && statuses.includes(code) ? code : 502;
        return {
          status,
          payload: { ok: false, error: error instanceof Error ? error.message : String(error) },
        };
      }
    };
  const unavailable = () => failure("That Civitai resource is unavailable.", 404);

  directRoute(
    app,
    "POST",
    "/api/civitai/images/:id/describe",
    answer(
      async ({ params, stop }, uncensored, account) => {
        if (account && !mayUseFeature(account, "promptAssistant"))
          throw failure(promptAssistantOff, 403);
        if (!describeImage) throw failure("The prompt assistant is not configured.", 503);
        const id = Number(params.id);
        if (!/^\d+$/.test(params.id) || !Number.isSafeInteger(id) || id < 1) throw unavailable();
        const mask = civitaiRatingMask(uncensored);
        const path = `images?imageId=${id}&browsingLevel=${mask}`;
        const url = await cached(path, path, ({ items }: Listing<CivitaiImage>) => {
          const image = items?.find((item) => item.id === id);
          if (image?.type !== "image" || !matchesMediaRating(image, mask)) throw unavailable();
          return image.url;
        });
        const timeout = AbortSignal.timeout(20_000);
        const signal = stop ? AbortSignal.any([stop, timeout]) : timeout;
        const response = await request(url, { signal }, { media: true });
        if (!response.ok) {
          await response.body?.cancel();
          throw failure("Civitai couldn't provide that image.", 502);
        }
        const mime = (response.headers.get("Content-Type") || "")
          .split(";")[0]
          .trim()
          .toLowerCase();
        const bytes = await limitedBody(response, maxImageBytes);
        return describeImage(account, { bytes, mime, signal: stop });
      },
      [403, 404, 409, 422, 429, 503],
    ),
    { stopOnDisconnect: true },
  );

  directRoute(
    app,
    "GET",
    "/api/civitai/enums",
    answer(() =>
      cached("enums", "enums", (enums: { ActiveBaseModel?: string[] }) => ({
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
        if (!page || page.view === "model" || cursor.length > 200)
          throw Object.assign(new Error("Choose valid Civitai filters."), { status: 404 });
        const ratings = selectedRatings(page, uncensored);
        if (ratings === 0) return { items: [], nextCursor: null };
        const pathname = listingPath(page, cursor, uncensored, ratings);
        const showModel = (model: CivitaiModel) =>
          (uncensored || !model.nsfw) && (!ratings || Boolean(Number(model.nsfwLevel) & ratings));
        const key = `${pathname} ${ratings} ${uncensored}`;
        const listing = await (view === "models"
          ? cached(key, pathname, ({ items, metadata }: Listing<CivitaiModel>) => ({
              items: (items ?? [])
                .filter(showModel)
                .map((model) => modelSummary(model, uncensored, ratings)),
              nextCursor: metadata?.nextCursor ? String(metadata.nextCursor) : null,
            }))
          : cached(key, pathname, ({ items, metadata }: Listing<CivitaiImage>) => ({
              items: (items ?? [])
                .filter((item) =>
                  ratings ? matchesMediaRating(item, ratings) : uncensored || safeLevel(item),
                )
                .map(imageItem),
              nextCursor: metadata?.nextCursor ? String(metadata.nextCursor) : null,
            })));
        if (view !== "models" || cursor || page.query || page.tag || page.username) return listing;
        const files = await installed().catch(() => ({}));
        const known = installedModels(files, catalogue(), uncensored);
        if (!known.size) return listing;
        const pin = new URLSearchParams(pathname.split("?")[1]);
        pin.set("limit", String(installedLimit));
        pin.set("period", "AllTime");
        pin.set("ids", [...known.keys()].slice(0, 100).join(","));
        pin.set("primaryFileOnly", "true");
        const pinPath = `models?${pin}`;
        const owned = await cached(
          `${pinPath} ${ratings} ${uncensored}`,
          pinPath,
          ({ items }: Listing<CivitaiModel>) =>
            (items ?? [])
              .filter((model) => known.has(model.id) && showModel(model))
              .map((model) => ({ ...modelSummary(model, uncensored, ratings), installed: true })),
        ).catch(() => []);
        return owned.length ? { ...listing, installed: owned } : listing;
      }),
    );
  directRoute(
    app,
    "GET",
    "/api/civitai/model-versions/:id",
    answer(async ({ params }, uncensored) => {
      const id = Number(params.id);
      if (!/^\d+$/.test(params.id) || !Number.isSafeInteger(id) || id < 1) throw unavailable();
      const pathname = `model-versions/${id}`;
      const version = await cached(
        `${pathname} ${uncensored}`,
        pathname,
        (item: CivitaiVersion) => {
          if (item?.id !== id || (!uncensored && item.model?.nsfw !== false)) throw unavailable();
          return {
            id,
            modelId:
              Number.isSafeInteger(item.modelId) && Number(item.modelId) > 0
                ? item.modelId
                : undefined,
            name: asText(item.name),
            baseModel: asText(item.baseModel),
            model: asText(item.model?.name),
            type: asText(item.model?.type),
            mature: item.model?.nsfw === true,
          };
        },
      );
      return { version };
    }),
  );
  directRoute(
    app,
    "GET",
    "/api/civitai/models/:id",
    answer(async ({ params, query }, uncensored) => {
      const search = searchOf(query);
      const page = civitaiPage(`/models/${params.id}${search.size ? `?${search}` : ""}`);
      if (page?.view !== "model") throw unavailable();
      const pathname = `models/${page.id}`;
      const ratings = selectedRatings(page, uncensored);
      return cached(`${pathname} ${ratings} ${uncensored}`, pathname, (model: CivitaiModel) => {
        if (!uncensored && model.nsfw) throw unavailable();
        return modelDetail(model, uncensored, ratings);
      }).then(async (model) => {
        const files = await installed().catch(() => ({}));
        const versions = installedModels(files, catalogue(), uncensored).get(model.id);
        return {
          model: versions
            ? {
                ...model,
                installed: true,
                versions: model.versions.map((version) => ({
                  ...version,
                  ...(versions.has(version.id) && { installed: true }),
                })),
              }
            : model,
        };
      });
    }),
  );
}

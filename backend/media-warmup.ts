import { setTimeout as delay } from "node:timers/promises";

import {
  eachGalleryItem,
  findGalleryItem,
  galleryRevisionValue,
  isGalleryHidden,
} from "./gallery/store.js";
import { galleryKey } from "./persistence/gallery-rows.ts";
import { yieldToEventLoop } from "./persistence/json-store.ts";
import { mediaType, videoPattern } from "./persistence/media-paths.ts";
import { logWarning } from "./runtime/crash-log.ts";
import { tracked } from "./runtime/event-loop.ts";
import { buildStats, cacheLimitBytes, viewParams, warmThumbnail } from "./thumbnails.ts";
import {
  encoderIdle,
  getComfyVideoPoster,
  getComfyVideoPreview,
  maxCacheBytes,
} from "./video-previews.ts";

/*
 * Builds the gallery's thumbnails, video posters and grid previews ahead of
 * their first view, so opening a large (imported) gallery shows cached tiles
 * instead of waiting on hundreds of builds. Newest first, one at a time, only
 * while no request is building, and resting as long as each build took, so it
 * never takes more than half a core from the studio. It stops short of
 * filling either cache, which would only sweep its own work away again.
 */
const imagePattern = /\.(png|jpe?g|webp|gif|avif|bmp|tiff?)$/i;
const thumbnailBudget = Math.floor(cacheLimitBytes / 2 / (64 * 1024));
// The viewer's display copies are larger: only the newest get one ahead of time.
const displayBudget = Math.floor(cacheLimitBytes / 4 / (1024 * 1024));
const posterBudget = Math.floor(maxCacheBytes / 4 / (32 * 1024));
const previewBudget = Math.floor(maxCacheBytes / 4 / (512 * 1024));
const settled = new Set<string>();
let warming: Promise<number | ReturnType<typeof logWarning>> | null = null;
let warmedRevision = 0;

type GalleryMedia = {
  id?: string;
  status?: string;
  url?: string;
  outputName?: string;
  filename?: string;
  upscale?: { url?: string };
};
type ViewParams = NonNullable<ReturnType<typeof viewParams>>;
type Media = ViewParams & { video: boolean };

/** The Studio media files an item shows: its original and its upscale. */
function itemMedia(item?: GalleryMedia | null): Media[] {
  if (item?.status !== "done" || isGalleryHidden(item)) return [];
  return [item.url, item.upscale?.url]
    .map(viewParams)
    .filter(
      (params): params is ViewParams =>
        params?.type === mediaType &&
        (videoPattern.test(params.filename) || imagePattern.test(params.filename)),
    )
    .map((params) => ({ ...params, video: videoPattern.test(params.filename) }));
}

/** Whether an item still shows a file: one deleted meanwhile is never built. */
function stillShown(item: GalleryMedia, { filename, subfolder, type }: Media) {
  return itemMedia(findGalleryItem({ named: [galleryKey(item)] })).some(
    (media) => media.filename === filename && media.subfolder === subfolder && media.type === type,
  );
}

const idle = () => buildStats().building === 0 && buildStats().waiting === 0 && encoderIdle();

// When the event loop last had a turn; see giveTurn.
let turnAt = 0;

/**
 * Lets other work run every 10 ms: done items and existing files resolve without waiting on
 * anything, so a pass over a large warmed gallery would otherwise hold the event loop throughout.
 */
async function giveTurn() {
  if (performance.now() - turnAt <= 10) return;
  await yieldToEventLoop();
  turnAt = performance.now();
}

/** Runs one build when the studio is otherwise quiet, then rests for as long as it took. */
async function quietly(
  key: string,
  item: GalleryMedia,
  media: Media,
  build: () => Promise<unknown>,
) {
  await giveTurn();
  if (settled.has(key)) return;
  while (!idle()) await delay(250, undefined, { ref: false });
  if (!stillShown(item, media)) return;
  const started = performance.now();
  try {
    await build();
  } catch {
    /* Unreadable or gone: its first view reports it. */
  }
  settled.add(key);
  const took = performance.now() - started;
  // An existing file is found in a millisecond or two; only real work rests.
  if (took > 5) await delay(took, undefined, { ref: false });
}

/** One pass over the gallery as it is now. Resolves to how many files it looked at. */
export async function warmGallery({
  items = eachGalleryItem({ status: "done" }),
}: { items?: Iterable<GalleryMedia> } = {}) {
  let images = 0;
  let displays = 0;
  let videos = 0;
  const previews: { item: GalleryMedia; media: Media }[] = [];
  for (const item of items) {
    // Newest first: once both budgets are spent, older items would only be read and skipped.
    if (images >= thumbnailBudget && videos >= posterBudget) break;
    await giveTurn();
    for (const media of itemMedia(item)) {
      const { filename, subfolder, type } = media;
      const key = `${type}:${subfolder}:${filename}`;
      if (media.video) {
        if (videos >= posterBudget) continue;
        videos += 1;
        await quietly(`poster:${key}`, item, media, () =>
          getComfyVideoPoster(filename, subfolder, type),
        );
        if (videos <= previewBudget) previews.push({ item, media });
      } else if (images < thumbnailBudget) {
        images += 1;
        await quietly(`thumb:${key}`, item, media, () => warmThumbnail(filename, subfolder, type));
        if (displays < displayBudget) {
          displays += 1;
          await quietly(`display:${key}`, item, media, () =>
            warmThumbnail(filename, subfolder, type, "display"),
          );
        }
      }
    }
  }
  // Posters first for every video: a grid shows those before any preview plays.
  for (const { item, media } of previews) {
    const { filename, subfolder, type } = media;
    await quietly(`preview:${type}:${subfolder}:${filename}`, item, media, () =>
      getComfyVideoPreview(filename, subfolder, type),
    );
  }
  return images + videos;
}

// A pass walks the whole gallery at most hourly (older items' new upscales, files the cache swept
// away); between, a change walks only records made since the previous pass began, an hour early
// for runs that finished later.
const wholeMs = 60 * 60_000;
let wholeAt = -Infinity;
let passAt = 0;

/** Starts a pass unless one is running; a change while it runs gets its own pass after. */
function warmGalleryNow() {
  if (warming) return warming;
  warmedRevision = galleryRevisionValue();
  const now = Date.now();
  const since = passAt - wholeMs;
  passAt = now;
  if (now - wholeAt >= wholeMs) wholeAt = now;
  warming = warmGallery(
    wholeAt === now ? {} : { items: eachGalleryItem({ status: "done", since }) },
  )
    .catch((error) => logWarning(`Media warm-up stopped: ${error.message}`))
    .finally(() => {
      warming = null;
    });
  return warming;
}

/**
 * Warms the gallery shortly after start and again whenever it changes
 * (imports, recovered runs, finished upscales). Items already done are
 * skipped by name.
 */
export function startMediaWarmup({ delayMs = 10_000, everyMs = 15_000 } = {}) {
  const first = setTimeout(() => void tracked("Media warmup", warmGalleryNow), delayMs).unref();
  const changes = setInterval(() => {
    if (galleryRevisionValue() !== warmedRevision) void tracked("Media warmup", warmGalleryNow);
  }, everyMs).unref();
  return () => {
    clearTimeout(first);
    clearInterval(changes);
  };
}

/**
 * A finished run's outputs, the moment they are delivered and before any
 * browser asks: a request that arrives meanwhile joins the same build.
 */
export function warmNewOutputs(outputs: readonly ({ url?: string } | null | undefined)[] = []) {
  for (const output of outputs) {
    const params = viewParams(output?.url);
    if (!params) continue;
    const { filename, subfolder, type, worker } = params;
    const build = videoPattern.test(filename)
      ? getComfyVideoPoster(filename, subfolder, type, worker)
      : imagePattern.test(filename)
        ? warmThumbnail(filename, subfolder, type, "thumb", worker).then(() =>
            warmThumbnail(filename, subfolder, type, "display", worker),
          )
        : null;
    build?.catch(() => {});
  }
}

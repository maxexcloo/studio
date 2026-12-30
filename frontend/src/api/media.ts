import { createSignal } from "solid-js";
import { thumbHashToDataURL } from "thumbhash";

import { api } from "./client";
import type { StoreMedia } from "./types.gen";

const params = (m: Pick<StoreMedia, "id">) => ({ params: { id: String(m.id) } });
export const thumbUrl = (m: Pick<StoreMedia, "id">) =>
  api.url("GET /api/media/{id}/thumb", params(m));
/** The thumbnail of the item a record is pictured by, where it has one. */
export const coverUrl = (id: number | undefined) => (id ? thumbUrl({ id }) : undefined);
/** What shows in an item's place, and its size: the upscale chosen for it, else the item itself. */
export const shown = (m: StoreMedia) =>
  m.upscaleId && m.upscaleWidth && m.upscaleHeight
    ? { id: m.upscaleId, width: m.upscaleWidth, height: m.upscaleHeight }
    : { id: m.id, width: m.width, height: m.height };
export const fileUrl = (m: Pick<StoreMedia, "id">) =>
  api.url("GET /api/media/{id}/file", params(m));
/** What the screen shows: the picture sized for it, or a video every browser plays; GIFs and audio get their original. Zoom, download and share use `fileUrl`. */
export const displayUrl = (m: Pick<StoreMedia, "id">) =>
  api.url("GET /api/media/{id}/file", { ...params(m), query: { size: "display" } });
/** The file without the prompt and settings written into it, for what leaves Studio by a share or a copy. */
export const cleanFileUrl = (m: Pick<StoreMedia, "id">) =>
  api.url("GET /api/media/{id}/file", { ...params(m), query: { size: "clean" } });
/** The still a video or audio item shows before it plays: a video's first frame, audio's thumbnail. */
export const posterUrl = (m: Pick<StoreMedia, "id" | "kind">) =>
  m.kind === "audio"
    ? thumbUrl(m)
    : api.url("GET /api/media/{id}/frame", { ...params(m), query: { at: "0" } });
/** How many placeholders are kept, some 3 MB; past it the longest unused goes, and is made again when next asked for. */
export const PLACEHOLDERS = 1000;
const placeholders = new Map<string, string>();
/** Counts the batches of placeholders told of, for tiles waiting on one. */
const [warmed, setWarmed] = createSignal(0);
/** An item's ThumbHash as an image URL, or none until Studio has made one. */
export function placeholderUrl(m: Pick<StoreMedia, "thumbhash">) {
  if (!m.thumbhash) return undefined;
  let url = placeholders.get(m.thumbhash);
  // Put back last, so the first is always the longest unused.
  if (url) placeholders.delete(m.thumbhash);
  else {
    const bytes = Uint8Array.from(atob(m.thumbhash), (c) => c.charCodeAt(0));
    url = thumbHashToDataURL(bytes);
    if (placeholders.size >= PLACEHOLDERS) placeholders.delete(placeholders.keys().next().value!);
  }
  placeholders.set(m.thumbhash, url);
  return url;
}
const idle =
  typeof requestIdleCallback === "function"
    ? (fn: (deadline: Pick<IdleDeadline, "timeRemaining">) => void) => void requestIdleCallback(fn)
    : (fn: (deadline: Pick<IdleDeadline, "timeRemaining">) => void) =>
        void setTimeout(() => {
          const end = performance.now() + 8;
          fn({ timeRemaining: () => Math.max(0, end - performance.now()) });
        }, 16);
/** How often tiles hear of placeholders made while more are on their way, in milliseconds. */
const TOLD_EVERY = 100;
const wanted = new Set<string>();
let working = false,
  untold = false,
  told = 0;
function work(deadline: Pick<IdleDeadline, "timeRemaining">) {
  for (const thumbhash of wanted) {
    if (deadline.timeRemaining() <= 1) break;
    wanted.delete(thumbhash);
    placeholderUrl({ thumbhash });
    untold = true;
  }
  const now = performance.now();
  // Every tile still waiting reads this again, so it doesn't follow each slice.
  if (untold && (!wanted.size || now - told >= TOLD_EVERY)) {
    untold = false;
    told = now;
    setWarmed((n) => n + 1);
  }
  working = wanted.size > 0;
  if (working) idle(work);
}
function want(thumbhash: string) {
  wanted.add(thumbhash);
  if (working) return;
  working = true;
  idle(work);
}
/**
 * Makes the placeholders of items about to show while the browser is idle, so tiles that mount
 * mid-scroll find them made. It makes only as many as are kept: a longer list's later tiles ask for
 * theirs as they come.
 */
export function warmPlaceholders(items: Pick<StoreMedia, "thumbhash">[]) {
  let room = PLACEHOLDERS - placeholders.size - wanted.size;
  for (const { thumbhash } of items) {
    if (room <= 0) return;
    if (!thumbhash || placeholders.has(thumbhash) || wanted.has(thumbhash)) continue;
    want(thumbhash);
    room--;
  }
}
/** `placeholderUrl` as a CSS background. */
export const placeholderOf = (m: Pick<StoreMedia, "thumbhash">) => {
  const url = placeholderUrl(m);
  return url && `url(${url}) center / cover`;
};
/** `placeholderOf` without decoding: none until one has been made while idle, then it follows. */
export const warmedPlaceholderOf = (m: Pick<StoreMedia, "thumbhash">) => {
  if (!m.thumbhash || placeholders.has(m.thumbhash)) return placeholderOf(m);
  want(m.thumbhash);
  warmed();
  return undefined;
};
/** How tiles and thumbnails name an item: its title, else a clip's first words, else its kind. */
export const mediaLabel = (m: Pick<StoreMedia, "kind" | "prompt" | "title">) =>
  m.title ||
  (m.kind === "audio" && m.prompt?.split(/[,.\n]/)[0].trim()) ||
  ({ audio: "Audio", video: "Video" }[m.kind] ?? "Image");
const divisor = (w: number, h: number): number => (h ? divisor(h, w % h) : w);
/** An item's aspect ratio, such as 16:9, as its settings name it or its size makes it. */
export function aspectOf(m: StoreMedia) {
  const size = /^(\d+)x(\d+)$/.exec(m.settings.size ?? "");
  if (!size) return m.settings.aspect;
  const w = +size[1],
    h = +size[2],
    d = divisor(w, h);
  return `${w / d}:${h / d}`;
}

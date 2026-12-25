import { createSignal } from "solid-js";
import { thumbHashToDataURL } from "thumbhash";

import { api } from "./client";
import type { StoreMedia } from "./types.gen";

const params = (m: Pick<StoreMedia, "id">) => ({ params: { id: String(m.id) } });
export const thumbUrl = (m: Pick<StoreMedia, "id">) =>
  api.url("GET /api/media/{id}/thumb", params(m));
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
const placeholders = new Map<string, string>();
/** Counts the idle batches `warmPlaceholders` has made, for tiles waiting on one. */
const [warmed, setWarmed] = createSignal(0, { ownedWrite: true });
/** An item's ThumbHash as an image URL, or none until Studio has made one. */
export function placeholderUrl(m: Pick<StoreMedia, "thumbhash">) {
  if (!m.thumbhash) return undefined;
  let url = placeholders.get(m.thumbhash);
  if (!url) {
    const bytes = Uint8Array.from(atob(m.thumbhash), (c) => c.charCodeAt(0));
    placeholders.set(m.thumbhash, (url = thumbHashToDataURL(bytes)));
  }
  return url;
}
/** Makes the placeholders of items about to show while the browser is idle, so tiles that mount mid-scroll find them made. */
export function warmPlaceholders(items: Pick<StoreMedia, "thumbhash">[]) {
  const waiting = items.filter((m) => m.thumbhash && !placeholders.has(m.thumbhash));
  if (!waiting.length) return;
  let next = 0;
  const schedule =
    typeof requestIdleCallback === "function"
      ? (fn: (deadline: IdleDeadline) => void) => requestIdleCallback(fn)
      : (fn: (deadline: IdleDeadline) => void) =>
          setTimeout(() => {
            const end = performance.now() + 8;
            fn({ didTimeout: false, timeRemaining: () => Math.max(0, end - performance.now()) });
          }, 16);
  const work = (deadline: IdleDeadline) => {
    const start = next;
    while (next < waiting.length && deadline.timeRemaining() > 1) placeholderUrl(waiting[next++]!);
    if (next > start) setWarmed((n) => n + 1);
    if (next < waiting.length) schedule(work);
  };
  schedule(work);
}
/** `placeholderUrl` as a CSS background. */
export const placeholderOf = (m: Pick<StoreMedia, "thumbhash">) => {
  const url = placeholderUrl(m);
  return url && `url(${url}) center / cover`;
};
/** `placeholderOf` without decoding: none until `warmPlaceholders` has made it, then it follows. */
export const warmedPlaceholderOf = (m: Pick<StoreMedia, "thumbhash">) => {
  if (!m.thumbhash || placeholders.has(m.thumbhash)) return placeholderOf(m);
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

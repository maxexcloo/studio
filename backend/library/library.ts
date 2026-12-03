import { setImmediate as yieldToServer } from "node:timers/promises";

import { localOutputFile } from "../comfy/comfy.ts";
import { type GalleryFile, importedImageFile } from "../gallery/files.ts";
import { galleryItems, putGalleryItems } from "../gallery/store.js";
import { galleryKey } from "../persistence/gallery-rows.ts";
import { probeVideo } from "../video-previews.ts";

type GalleryVideo = GalleryFile & {
  width?: unknown;
  height?: unknown;
  playbackDurationMs?: unknown;
};
type VideoInfo = NonNullable<Awaited<ReturnType<typeof probeVideo>>>;

/** The file on this computer behind a video in the gallery, or null. */
function videoFileOf(item: GalleryVideo) {
  if (typeof item.url !== "string" || !item.url.startsWith("/comfy/view?"))
    return importedImageFile(item) || null;
  const params = new URLSearchParams(item.url.slice(item.url.indexOf("?") + 1));
  return localOutputFile(
    params.get("filename") || "",
    params.get("subfolder") || "",
    params.get("type") || "output",
  );
}

let filling: Promise<number> | null = null;
const missingSize = (item: GalleryVideo) => !(Number(item.width) > 0 && Number(item.height) > 0);
const missingDuration = (item: GalleryVideo) => !(Number(item.playbackDurationMs) > 0);

/** Read missing playback metadata from saved videos one file at a time. */
export function fillVideoMetadata() {
  if (filling) return filling;
  filling = (async () => {
    const videos: GalleryVideo[] = galleryItems({ type: "video", status: "done" });
    const missing = videos.filter((item) => missingSize(item) || missingDuration(item));
    let filled = 0;
    let batch = new Map<string, VideoInfo>();
    const flush = () => {
      if (!batch.size) return;
      const metadata = batch;
      batch = new Map();
      const current: GalleryVideo[] = galleryItems({ named: [...metadata.keys()] });
      const updated = current.flatMap((item) => {
        const info = metadata.get(galleryKey(item));
        if (!info) return [];
        const size = missingSize(item) && { width: info.width, height: info.height };
        const duration = info.durationMs > 0 &&
          missingDuration(item) && { playbackDurationMs: info.durationMs };
        return size || duration ? [{ ...item, ...size, ...duration }] : [];
      });
      putGalleryItems(updated);
      filled += updated.length;
    };
    for (const item of missing) {
      const file = videoFileOf(item);
      const info = file ? await probeVideo(file) : null;
      if (info) batch.set(galleryKey(item), info);
      if (batch.size >= 25) flush();
      await yieldToServer();
    }
    flush();
    return filled;
  })().finally(() => {
    filling = null;
  });
  return filling;
}

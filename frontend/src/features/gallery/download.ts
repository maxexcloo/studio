import type { MediaItem } from "../../../../shared/media";
import { mediaSource } from "./mediaSource";

/** Single-result actions save the displayed media; only bulk selection uses ZIP. */
export function mediaDownload(item: MediaItem) {
  const extension = item.type === "video" ? "mp4" : "png";
  const base =
    (item.outputName || item.filename || `studio-${item.id}`)
      .replace(/[\\/:*?"<>|]/g, " ")
      .trim()
      .slice(0, 80) || "studio";
  const filename = /\.[a-z0-9]{2,5}$/i.test(base) ? base : `${base}.${extension}`;
  const selected = mediaSource(item);
  return {
    href: selected.url || "",
    download: selected.upscaled ? filename.replace(/\.[^.]+$/, `.${extension}`) : filename,
  };
}

/** A Studio video as the looping GIF backend/gallery/video-previews.ts exports; null for anything else. */
export function videoGif(item: MediaItem) {
  const { href, download } = mediaDownload(item);
  if (item.type !== "video" || !href.startsWith("/comfy/view?")) return null;
  return {
    href: `${href.replace("/comfy/view?", "/comfy/video-preview?")}&format=gif`,
    download: download.replace(/\.[^.]+$/, ".gif"),
  };
}

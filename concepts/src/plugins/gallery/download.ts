import type { MediaItem } from "@/media/catalogue";

export default function download(item: MediaItem) {
  const link = document.createElement("a");
  link.href = item.src;
  link.download = `${item.title}.${item.kind === "video" ? "mp4" : "webp"}`;
  link.click();
}

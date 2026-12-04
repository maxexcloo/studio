import type { Host } from "@/core";
import type { MediaItem } from "@/media/catalogue";

/** Placeholder: the real action searches Civitai through the backend. */
export default function similar(item: MediaItem, { setPrompt }: Host) {
  setPrompt(`Similar to “${item.title}”`);
}

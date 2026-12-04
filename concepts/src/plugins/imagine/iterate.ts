import type { Host } from "@/core";
import type { MediaItem } from "@/media/catalogue";

export default function iterate(item: MediaItem, { go, setPrompt }: Host) {
  setPrompt(`Variation of “${item.title}”`);
  go("imagine");
}

import { displayUrl, posterUrl } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import { slowLink } from "../shell/warm";

// Images held decoded, oldest first: a few past the upcoming window so Undo still finds them.
const KEEP = 12;
const AHEAD = 8;
const SLOW_AHEAD = 2;
const held = new Map<string, HTMLImageElement>();
let wanted: string[] = [];
let loading = false;

const urlOf = (m: StoreMedia) => (m.kind === "video" ? posterUrl(m) : displayUrl(m));

/**
 * Loads and decodes upcoming image cards behind the visible stack at low priority, so swiping
 * through images stays instant. Respects slow connections and keeps a small bounded cache.
 */
export function warmDeckImages(media: readonly StoreMedia[], opts?: { skipSlow?: boolean }) {
  const slow = slowLink();
  if (opts?.skipSlow && slow) return;
  const urls = media.slice(0, slow ? SLOW_AHEAD : AHEAD).map(urlOf);
  for (const url of urls) {
    const img = held.get(url);
    if (img) {
      held.delete(url);
      held.set(url, img);
    }
  }
  wanted = urls;
  if (loading) return;
  void drain();
}

async function drain() {
  loading = true;
  while (true) {
    const url = wanted.find((u) => !held.has(u));
    if (!url) break;
    const img = new Image();
    img.fetchPriority = "low";
    img.decoding = "async";
    img.src = url;
    held.set(url, img);
    try {
      await img.decode();
    } catch {
      if (held.get(url) === img) held.delete(url);
      wanted = wanted.filter((u) => u !== url);
    }
    for (const old of held.keys()) {
      if (held.size <= KEEP) break;
      if (wanted.includes(old)) continue;
      held.delete(old);
    }
  }
  loading = false;
}

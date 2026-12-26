import { fileUrl } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import { desktop } from "../../lib/viewport";

// Clips held whole, oldest first: bounded tighter on phones to prevent iOS WebContent jetsam reloads.
const keepLimit = () => (desktop() ? 8 : 3);
const aheadLimit = () => (desktop() ? undefined : 2);
// A clip that takes longer (ms) to load shows a slow connection, which then loads only the next one ahead.
const SLOW = 4000;
const held = new Map<number, string>();
let wanted: StoreMedia[] = [],
  loading = false,
  slow = false;

/** Where a clip plays from: the copy loaded ahead, else Studio. */
export const clipUrl = (m: Pick<StoreMedia, "id">) => held.get(m.id) ?? fileUrl(m);

/**
 * Loads the clips coming up, one after another behind whatever plays, in place of those asked for
 * before. Held whole, as Safari's player doesn't read what a page fetched into its cache.
 */
export async function loadAhead(clips: StoreMedia[]) {
  wanted = clips;
  if (loading) return;
  loading = true;
  for (let m; (m = wanted.slice(0, slow ? 1 : aheadLimit()).find((c) => !held.has(c.id)));) {
    const { id } = m,
      began = performance.now();
    try {
      const response = await fetch(fileUrl(m), { priority: "low" });
      if (!response.ok) throw new Error(response.statusText);
      held.set(id, URL.createObjectURL(await response.blob()));
      slow = performance.now() - began > SLOW;
    } catch {
      // It loads as its card comes up instead.
      wanted = wanted.filter((c) => c.id !== id);
    }
    const max = keepLimit();
    for (const [old, url] of held) {
      if (held.size <= max) break;
      if (wanted.some((c) => c.id === old)) continue;
      URL.revokeObjectURL(url);
      held.delete(old);
    }
  }
  loading = false;
}

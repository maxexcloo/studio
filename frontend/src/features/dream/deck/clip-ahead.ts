import { studioFetch } from "../../../api/client";
import { displayUrl, fileUrl, placeholderUrl, posterUrl } from "../../../api/media";
import type { StoreMedia } from "../../../api/types.gen";
import { desktop } from "../../../lib/screen/viewport";
import type { DeckMedia } from "../../../ui/deck/deck-card";

// Clips held whole, oldest first: bounded tighter on phones to prevent iOS WebContent jetsam reloads.
const keepLimit = () => (desktop() ? 8 : 3);
const aheadLimit = () => (desktop() ? undefined : 2);
// A clip that takes longer (ms) to load shows a slow connection, which then loads only the next one ahead.
const SLOW = 4000;
const held = new Map<number, string>();
const pinned = new Map<number, number>();
let wanted: StoreMedia[] = [],
  loading = false,
  slow = false;

/** Where a clip plays from: the copy loaded ahead, else Studio's, which every browser plays. */
const clipUrl = (m: Pick<StoreMedia, "id">) => held.get(m.id) ?? displayUrl(m);

/** Keeps a clip's blob URL alive while a card has it mounted. */
export function pinClip(id: number) {
  pinned.set(id, (pinned.get(id) ?? 0) + 1);
  return () => {
    const left = (pinned.get(id) ?? 1) - 1;
    if (left > 0) pinned.set(id, left);
    else pinned.delete(id);
  };
}

/** Drops a broken preloaded blob URL so playback can fall back to the original file. */
function dropClip(id: number) {
  const url = held.get(id);
  if (!url) return;
  URL.revokeObjectURL(url);
  held.delete(id);
}

/** A gallery item as a card shows it, its clip from the copy loaded ahead by the time it mounts. */
export const deckMedia = (m: StoreMedia): DeckMedia => ({
  kind: m.kind,
  title: m.title,
  width: m.width,
  height: m.height,
  still: m.kind === "image" ? displayUrl(m) : posterUrl(m),
  placeholder: placeholderUrl(m),
  get clip() {
    return clipUrl(m);
  },
  lost: () => {
    dropClip(m.id);
    return fileUrl(m);
  },
});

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
      const response = await studioFetch(displayUrl(m), { priority: "low" });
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
      if (wanted.some((c) => c.id === old) || pinned.has(old)) continue;
      URL.revokeObjectURL(url);
      held.delete(old);
    }
  }
  loading = false;
}

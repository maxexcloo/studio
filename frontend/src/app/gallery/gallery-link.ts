import type { Kind, Output, Transient } from "./gallery-state";

/** The gallery's views: the ID, which its page count goes by too, and label. */
export const VIEWS = [
  ["all", "All"],
  ["archived", "Archived"],
  ["chats", "Chats"],
  ["civitai", "Civitai"],
  ["comparisons", "Comparisons"],
  ["disliked", "Disliked"],
  ["dream", "Dream"],
  ["imported", "Imported"],
  ["liked", "Liked"],
  ["reddit", "Reddit"],
  ["review", "Review"],
  ["runs", "Runs"],
  ["uploads", "Uploads"],
] as const;

/** Views audio has none of: no chat, comparison, Dream or source makes it, and Review deals none. */
const SEEN_ONLY = ["chats", "civitai", "comparisons", "dream", "reddit", "review"];
/** The plugin a view needs. */
const NEEDS: Record<string, string> = {
  chats: "chat",
  civitai: "civitai",
  comparisons: "compare",
  dream: "dream",
  reddit: "reddit",
};

/**
 * Whether a gallery has a view while it lists `output`: some need their plugin and audio alone has
 * few. Uploads is split out of Imported for audio, and elsewhere only when Civitai or Reddit also
 * lists beside it.
 */
export function hasView(view: string, kind: Kind, output: Output, plugin: (id: string) => boolean) {
  const audio = kind === "video" && output === "audio";
  if (audio && SEEN_ONLY.includes(view)) return false;
  if (NEEDS[view]) return plugin(NEEDS[view]);
  if (view === "uploads") return audio || plugin("civitai") || plugin("reddit");
  return /^collection:\w+$/.test(view) || VIEWS.some(([id]) => id === view);
}

/**
 * What a gallery link opens: `?ids=` or `?origin=&origin-ref=` (with the thread's `title`, and
 * `set` for one of its runs) the plain list, or Review with `view=review`, narrowed until the chip is
 * removed, `?view=` a view the gallery `has`.
 */
export function linkTarget(
  search: string,
  has: (view: string) => boolean,
): { view: string; narrowing: Transient } | undefined {
  const q = new URLSearchParams(search);
  const ids = q.get("ids"),
    ref = q.get("origin-ref"),
    view = q.get("view");
  if (ids) return { view: "all", narrowing: { ids } };
  if (ref) {
    const thread = { origin: q.getAll("origin"), ref, title: q.get("title") || undefined };
    const set = Number(q.get("set"));
    return {
      view: view === "review" && has(view) ? view : "all",
      narrowing: set ? { thread, set: { id: set, title: "" } } : { thread },
    };
  }
  if (view && has(view)) return { view, narrowing: {} };
}

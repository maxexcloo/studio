import type { Kind, Transient } from "./gallery-state";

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

/** Items brought in from outside Studio: Imported, Uploads, then external sources. */
export const IMPORTED_VIEWS = ["imported", "uploads", "civitai", "reddit"] as const;
export const isImportedView = (view: string) =>
  (IMPORTED_VIEWS as readonly string[]).includes(view);

/**
 * Whether a gallery has a view: chats, comparisons, Dream, Civitai and Reddit need their plugin,
 * and none makes audio; Audio drops Review and always offers Uploads alongside Imported, while
 * Images and Videos split Uploads out only when Civitai or Reddit also lists beside it.
 */
export const hasView = (view: string, kind: Kind, plugin: (id: string) => boolean) =>
  view === "chats"
    ? kind !== "audio" && plugin("chat")
    : view === "comparisons"
      ? kind !== "audio" && plugin("compare")
      : view === "dream"
        ? kind !== "audio" && plugin("dream")
        : view === "civitai"
          ? kind !== "audio" && plugin("civitai")
          : view === "reddit"
            ? kind !== "audio" && plugin("reddit")
            : view === "review"
              ? kind !== "audio"
              : view === "uploads"
                ? kind === "audio" || plugin("civitai") || plugin("reddit")
                : /^collection:\w+$/.test(view) || VIEWS.some(([id]) => id === view);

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

import type { Kind, Transient } from "./state";

/** The gallery's views: id, label and the page count that sizes it. */
export const VIEWS: [
  string,
  string,
  (
    | "all"
    | "archived"
    | "chats"
    | "comparisons"
    | "dream"
    | "liked"
    | "review"
    | "runs"
    | "uploads"
    | undefined
  ),
][] = [
  ["all", "All", "all"],
  ["archived", "Archived", "archived"],
  ["chats", "Chats", "chats"],
  ["comparisons", "Comparisons", "comparisons"],
  ["dream", "Dream", "dream"],
  ["liked", "Liked", "liked"],
  ["review", "Review", "review"],
  ["runs", "Runs", "runs"],
  ["uploads", "Uploads", "uploads"],
];
/** Whether a gallery has a view: chats, comparisons and Dream need their plugin, and none makes audio. */
export const hasView = (view: string, kind: Kind, plugin: (id: string) => boolean) =>
  view === "chats"
    ? kind !== "audio" && plugin("chat")
    : view === "comparisons"
      ? kind !== "audio" && plugin("compare")
      : view === "dream"
        ? kind !== "audio" && plugin("dream")
        : /^collection:\d+$/.test(view) || VIEWS.some(([id]) => id === view);

/**
 * What a gallery link opens: `?ids=` or `?origin=&origin-ref=` (with the thread's `title`, and
 * `set` for one of its runs) the plain list narrowed until the chip is removed, `?view=` a view the
 * gallery `has`.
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
    return { view: "all", narrowing: set ? { thread, set: { id: set, title: "" } } : { thread } };
  }
  if (view && has(view)) return { view, narrowing: {} };
}

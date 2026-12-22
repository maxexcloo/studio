import type { Kind, Transient } from "./state";

/** The gallery's views: id, label and the page count that sizes it. */
export const VIEWS: [
  string,
  string,
  "all" | "archived" | "dream" | "review" | "uploads" | undefined,
][] = [
  ["all", "All", "all"],
  ["archived", "Archived", "archived"],
  ["comparisons", "Comparisons", undefined],
  ["dream", "Dream", "dream"],
  ["review", "Review", "review"],
  ["runs", "Runs", undefined],
  ["uploads", "Uploads", "uploads"],
];
/** Whether a gallery has a view: comparisons and Dream need their plugin, and neither makes audio. */
export const hasView = (view: string, kind: Kind, plugin: (id: string) => boolean) =>
  view === "comparisons"
    ? kind !== "audio" && plugin("compare")
    : view === "dream"
      ? kind !== "audio" && plugin("dream")
      : /^collection:\d+$/.test(view) || VIEWS.some(([id]) => id === view);

/**
 * What a gallery link opens: `?ids=` or `?origin=&origin-ref=` (with the thread's `title`) the plain
 * list narrowed until the chip is removed, `?view=` a view the gallery `has`.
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
    return { view: "all", narrowing: { thread } };
  }
  if (view && has(view)) return { view, narrowing: {} };
}

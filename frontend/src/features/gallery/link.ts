import type { Transient } from "./state";

const VIEW = /^(all|archived|comparisons|dream|review|runs|uploads|collection:\d+)$/;
/**
 * What a gallery link opens: `?ids=` or `?origin=&origin-ref=` (with the thread's `title`) the plain
 * list narrowed until the chip is removed, `?view=` a view.
 */
export function linkTarget(search: string): { view: string; narrowing: Transient } | undefined {
  const q = new URLSearchParams(search);
  const ids = q.get("ids"),
    ref = q.get("origin-ref"),
    view = q.get("view");
  if (ids) return { view: "all", narrowing: { ids } };
  if (ref) {
    const thread = { origin: q.getAll("origin"), ref, title: q.get("title") || undefined };
    return { view: "all", narrowing: { thread } };
  }
  if (view && VIEW.test(view)) return { view, narrowing: {} };
}

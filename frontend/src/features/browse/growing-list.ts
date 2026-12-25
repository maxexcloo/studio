import { createEffect, createSignal, untrack } from "solid-js";

/**
 * Keeps a viewer's list growing as its listing loads more pages, never dropping items the listing
 * removes while the viewer is open (such as one hidden or unliked).
 */
export function useGrowingList<T extends { id: string | number }>(items: () => T[]) {
  const [list, setList] = createSignal(untrack(items));
  createEffect(items, (next) => {
    const have = new Set(untrack(list).map((item) => item.id));
    const more = next.filter((item) => !have.has(item.id));
    if (more.length) setList((current) => [...current, ...more]);
  });
  return list;
}

import { createSignal, untrack } from "solid-js";

/**
 * What a screen keeps for as long as its history entry lasts: a search, a scroll. A screen that
 * unmounts for another page finds it again when history returns to the entry, while a fresh visit
 * starts clean. Held in memory, the entry carrying only the id of its bag (`lib/history/back.ts` keeps it
 * through a replace and along iOS's trail).
 */
const bags = new Map<string, Map<string, unknown>>();

/** What the current entry holds under `key`. */
export const recall = <T>(key: string) => bags.get(history.state?.bag)?.get(key) as T | undefined;

/** Holds `value` under `key` on the current entry. */
export function remember(key: string, value: unknown) {
  let id: string | undefined = history.state?.bag;
  if (!id) history.replaceState({ ...history.state, bag: (id = crypto.randomUUID()) }, "");
  if (!bags.has(id)) bags.set(id, new Map());
  bags.get(id)!.set(key, value);
}

/** A signal the current entry holds under `key`, starting from what it held. */
export function kept<T>(key: string, initial: T) {
  // Boxed, as a signal reads a bare function for a computation.
  const [box, set] = createSignal({ value: recall<T>(key) ?? initial });
  return [
    // oxlint-disable-next-line solid/reactivity -- the accessor its callers track
    () => box().value,
    (next: T | ((was: T) => T)) => {
      const value = next instanceof Function ? next(untrack(box).value) : next;
      remember(key, value);
      set({ value });
    },
  ] as const;
}

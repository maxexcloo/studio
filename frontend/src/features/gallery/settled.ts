import { createEffect, createSignal, untrack } from "solid-js";

/**
 * `read`'s value as of its last settling. Query data refetching (a next page, an event's refresh)
 * marks everything that reads it pending, and the Loading boundary tracks each such reader; tiles
 * that read these copies instead are never pending.
 */
export function createSettled<T>(read: () => T) {
  const [value, setValue] = createSignal({ is: untrack(read) }, { ownedWrite: true });
  createEffect(read, (is) => void setValue({ is }));
  return () => value().is;
}

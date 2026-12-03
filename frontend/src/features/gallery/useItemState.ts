import { type SetStateAction, useState } from "react";

/**
 * State that belongs to one item, for surfaces such as the viewer's actions that stay mounted as
 * they step between items: it starts afresh from `initial` when `itemId` changes, and a setter kept
 * from another item (a request that settles after a step) leaves this item's state alone.
 */
export function useItemState<T>(itemId: string, initial: T | (() => T)) {
  const start = () => (typeof initial === "function" ? (initial as () => T)() : initial);
  const [state, setState] = useState(() => ({ itemId, value: start() }));
  let current = state;
  if (state.itemId !== itemId) {
    current = { itemId, value: start() };
    setState(current);
  }
  const set = (next: SetStateAction<T>) =>
    setState((last) =>
      last.itemId !== itemId
        ? last
        : {
            itemId,
            value: typeof next === "function" ? (next as (value: T) => T)(last.value) : next,
          },
    );
  return [current.value, set] as const;
}

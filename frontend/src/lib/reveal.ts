import { createEffect, createMemo, createSignal } from "solid-js";

/**
 * A long grouped list of controls, mounted a screenful at first and a screenful more each frame,
 * so opening a page of a hundred rows paints its top without one long task. `groups` lists the
 * groups with a row shown, and `rows` a group's rows shown so far.
 */
export function useRevealed<G, R>(all: () => G[], rowsOf: (g: G) => R[], step = 10) {
  const starts = createMemo(() => {
    let total = 0;
    const at = new Map<G, number>();
    for (const g of all()) {
      at.set(g, total);
      total += rowsOf(g).length;
    }
    return { at, total };
  });
  const [count, setCount] = createSignal(step, { ownedWrite: true });
  createEffect(
    () => count() < starts().total && count(),
    (shown) => {
      if (shown === false) return;
      const frame = requestAnimationFrame(() => setCount(shown + step));
      return () => cancelAnimationFrame(frame);
    },
  );
  const start = (g: G) => starts().at.get(g) ?? 0;
  return {
    groups: () => all().filter((g) => start(g) < count()),
    rows: (g: G) => rowsOf(g).slice(0, count() - start(g)),
  };
}

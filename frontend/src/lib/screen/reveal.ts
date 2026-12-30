import { createEffect, createMemo, createSignal, onSettled } from "solid-js";

/**
 * False as a view mounts and true from its first frame, before that frame paints: what waits on it
 * mounts in a task of its own without the view visibly changing.
 */
export function useFirstFrame() {
  const [on, setOn] = createSignal(false);
  onSettled(() => {
    const frame = requestAnimationFrame(() => setOn(true));
    return () => cancelAnimationFrame(frame);
  });
  return on;
}

/**
 * Sections that mount on first visit and stay: `seen` says whether one has shown, and `visit`
 * records a move to another before the address changes.
 */
export function useVisited(current: () => string | undefined) {
  const [visited, setVisited] = createSignal<string[]>([]);
  return {
    seen: (id: string) => visited().includes(id) || current() === id,
    visit: (id: string) => setVisited((v) => [...new Set([...v, current() ?? id, id])]),
  };
}

/**
 * A long grouped list of controls, mounted a screenful at first and a screenful more each frame,
 * so opening a page of a hundred rows paints its top without one long task. `groups` lists the
 * groups with a row shown, `rows` a group's rows shown so far, and `done` whether every row is.
 */
export function useRevealed<G, R>(all: () => G[], rowsOf: (g: G) => R[], step = 6) {
  const starts = createMemo(() => {
    let total = 0;
    const at = new Map<G, number>();
    for (const g of all()) {
      at.set(g, total);
      total += rowsOf(g).length;
    }
    return { at, total };
  });
  const [count, setCount] = createSignal(step);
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
    done: () => count() >= starts().total,
    groups: () => all().filter((g) => start(g) < count()),
    rows: (g: G) => rowsOf(g).slice(0, count() - start(g)),
  };
}

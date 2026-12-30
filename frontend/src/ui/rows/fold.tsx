import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, deep } from "solid-js";

import { FOLDING, motionScale, reducedMotion } from "../../lib/screen/motion";

/**
 * A part of a composer that opens and shuts by its height (`.fold`). It stays mounted, so what it
 * holds opens at once; shut, it is out of sight, of Tab's reach and of screen readers.
 */
export const Fold = (props: { open: boolean; children: JSX.Element }) => (
  <div
    class="fold"
    data-folded={props.open ? undefined : ""}
    aria-hidden={props.open ? undefined : "true"}
  >
    <div>{props.children}</div>
  </div>
);

/** What a `Fold` holds: `value`, and once that goes, its last until the fold has shut over it. */
export function useFolding<T>(value: () => T | false | undefined) {
  const [shut, setShut] = createSignal(true);
  createEffect(
    () => !!value(),
    (open) => {
      if (open) return void setShut(false);
      const timer = setTimeout(
        () => setShut(true),
        reducedMotion.matches ? 0 : FOLDING * motionScale(),
      );
      return () => clearTimeout(timer);
    },
  );
  return createMemo<T | undefined>((was) => {
    const now = value();
    // A copy: a query's data read on after its key changes waits for the new key's, which never comes
    // for one that is off, and that wait would hold the very change that shuts the fold.
    return now ? deep(now) : shut() ? undefined : was;
  });
}

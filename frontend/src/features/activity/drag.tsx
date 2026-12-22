import { GripVertical } from "lucide";
import { createSignal } from "solid-js";

import { reorder } from "../../lib/drag";
import { Icon } from "../../ui/icon";

/** A movable row's place among the movable rows, for its `data-order`, and its handle. */
export type Drag = {
  at: () => number;
  grip: (el: HTMLElement) => void;
};

/**
 * Reordering over row ids by a grip, by touch, mouse or ↑ and ↓ (`lib/drag.ts`), within the
 * `data-reorder` list. `order` holds the dragged order, kept after the drop until `reset` so rows
 * don't snap back before the server answers; `drop` receives the final order.
 */
export function createReorder(ids: () => string[], drop: (order: string[]) => void) {
  const [order, setOrder] = createSignal<string[]>();
  const current = () => order() ?? ids();
  // A drag in hand moves the rows as it goes and drops once let go; a key drops at once.
  let pressed = false,
    moved = false;
  const drag = (id: string): Drag => {
    const at = () => current().indexOf(id);
    return {
      at,
      grip: (el) => {
        reorder(el, {
          at,
          move: (from, to) => {
            const next = [...current()];
            if (to >= next.length) return;
            next.splice(to, 0, ...next.splice(from, 1));
            if (!pressed) return drop(next);
            moved = true;
            setOrder(next);
          },
        });
        el.addEventListener("pointerdown", () => {
          pressed = true;
          moved = false;
          const done = new AbortController();
          const end = () => {
            done.abort();
            pressed = false;
            if (moved && order()) drop(order()!);
          };
          addEventListener("pointerup", end, { signal: done.signal });
          addEventListener("pointercancel", end, { signal: done.signal });
        });
      },
    };
  };
  return { drag, order, reset: () => setOrder(undefined) };
}

/** The drag handle; focused, ↑ and ↓ move the row a place. */
export const Grip = (props: { drag: Drag }) => (
  <button
    type="button"
    aria-label="Reorder"
    title="Drag, or press ↑ or ↓, to reorder"
    ref={(el) => props.drag.grip(el)}
    class="grid size-8 pointer-coarse:size-11 cursor-grab touch-none place-items-center rounded-sm text-muted focus-visible:status-focused"
  >
    <Icon of={GripVertical} class="size-4" />
  </button>
);

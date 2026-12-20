import { GripVertical } from "lucide";
import { createSignal } from "solid-js";

import { Icon } from "../../ui/icon";

/** What a draggable row spreads onto its `<li>` and the handle that starts the drag. */
export type Drag = {
  li: {
    draggable: "true" | "false";
    onDragEnd: () => void;
    onDragOver: (e: DragEvent) => void;
  };
  /** One place earlier (-1) or later (1), from the keyboard. */
  move: (by: -1 | 1) => void;
  start: () => void;
  stop: () => void;
};

/**
 * Drag-to-reorder over row ids. `order` holds the dragged order, kept after the drop until `reset`
 * so rows don't snap back before the server answers; `drop` receives the final order.
 */
export function createReorder(ids: () => string[], drop: (order: string[]) => void) {
  const [dragging, setDragging] = createSignal<string>();
  const [order, setOrder] = createSignal<string[]>();
  const end = () => {
    setDragging(undefined);
    const done = order();
    if (done) drop(done);
  };
  const drag = (id: string): Drag => ({
    li: {
      draggable: dragging() === id ? "true" : "false",
      onDragEnd: end,
      onDragOver: (e) => {
        const from = dragging();
        if (!from || from === id) return;
        e.preventDefault();
        const next = [...(order() ?? ids())];
        next.splice(next.indexOf(id), 0, ...next.splice(next.indexOf(from), 1));
        setOrder(next);
      },
    },
    move: (by) => {
      const next = [...ids()],
        i = next.indexOf(id);
      if (!next[i + by]) return;
      [next[i], next[i + by]] = [next[i + by], next[i]];
      drop(next);
    },
    start: () => setDragging(id),
    stop: () => dragging() === id && !order() && setDragging(undefined),
  });
  return { drag, order, reset: () => setOrder(undefined) };
}

/** The drag handle; focused, ↑ and ↓ move the row a place. */
export const Grip = (props: { drag: Drag }) => (
  <button
    type="button"
    aria-label="Reorder"
    title="Drag, or press ↑ or ↓, to reorder"
    onPointerDown={() => props.drag.start()}
    onPointerUp={() => props.drag.stop()}
    onKeyDown={(e) => {
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
      e.preventDefault();
      props.drag.move(e.key === "ArrowUp" ? -1 : 1);
    }}
    class="grid size-8 pointer-coarse:size-11 cursor-grab touch-none place-items-center rounded-sm text-muted focus-visible:status-focused"
  >
    <Icon of={GripVertical} class="size-4" />
  </button>
);

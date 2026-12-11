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
    start: () => setDragging(id),
    stop: () => dragging() === id && !order() && setDragging(undefined),
  });
  return { drag, order, reset: () => setOrder(undefined) };
}

export const Grip = (props: { drag: Drag }) => (
  <span
    aria-hidden="true"
    onPointerDown={() => props.drag.start()}
    onPointerUp={() => props.drag.stop()}
    class="grid size-8 cursor-grab touch-none place-items-center text-muted"
  >
    <Icon of={GripVertical} class="size-4" />
  </span>
);

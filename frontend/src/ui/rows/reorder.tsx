import { ArrowDown, ArrowDownToLine, ArrowUp, ArrowUpToLine, GripVertical } from "lucide";
import { createSignal, Show } from "solid-js";

import { reorder } from "../../lib/gestures/reorder";
import { Button } from "../buttons/button";
import { Icon } from "../marks/icon";
import type { MenuItem } from "../menus/menu";

/** A movable row's place among the movable rows, for its `data-order`, and its handle. */
export type Drag = {
  at: () => number;
  grip: (el: HTMLElement) => void;
};

/** Click/tap move actions for a waiting group, run, or job. */
export type MoveActions = {
  canUp: boolean;
  canDown: boolean;
  onUp: () => void;
  onDown: () => void;
  onFront?: () => void;
  onBack?: () => void;
};

/**
 * Reordering over row ids by a grip, by touch, mouse or ↑ and ↓ (`lib/gestures/drag.ts`), within the
 * `data-reorder` list. `order` holds the dragged order, kept after the drop until `reset` so rows
 * don't snap back before the server answers; `drop` receives the final order and the row moved. A row moves only to
 * a place `allowed` takes, so one it refuses is no drop target.
 */
export function createReorder(
  ids: () => string[],
  allowed: (order: string[]) => boolean,
  drop: (order: string[], id: string) => void,
) {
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
          // The row's own place, as a refused move leaves it where the pointer isn't.
          move: (_, to) => {
            const next = [...current()];
            if (to >= next.length) return;
            next.splice(to, 0, ...next.splice(at(), 1));
            if (!allowed(next)) return;
            if (!pressed) return drop(next, id);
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
            if (moved && order()) drop(order()!, id);
          };
          addEventListener("pointerup", end, { signal: done.signal });
          addEventListener("pointercancel", end, { signal: done.signal });
        });
      },
    };
  };
  /** Moves a row from one place to another at once, as its arrows do. */
  const step = (from: number, to: number) => {
    const next = [...ids()];
    const [id] = next.splice(from, 1);
    next.splice(to, 0, id!);
    drop(next, id!);
  };
  return { drag, order, reset: () => setOrder(undefined), step };
}

/** Up/Down click buttons for moving a waiting group, set, or job. */
export const MoveButtons = (props: { label: string; move?: MoveActions }) => (
  <Show when={props.move && (props.move.canUp || props.move.canDown)}>
    <div class="flex shrink-0 items-center">
      <Button
        size="sm"
        variant="ghost"
        label={`Move ${props.label} Up`}
        disabled={!props.move!.canUp}
        onClick={() => props.move!.onUp()}
      >
        <Icon of={ArrowUp} />
      </Button>
      <Button
        size="sm"
        variant="ghost"
        label={`Move ${props.label} Down`}
        disabled={!props.move!.canDown}
        onClick={() => props.move!.onDown()}
      >
        <Icon of={ArrowDown} />
      </Button>
    </div>
  </Show>
);

/** A row's moves for its `⋯`, beside its grip. */
export const moveItems = (move?: MoveActions): MenuItem[] => {
  const row = (can: boolean | undefined, label: string, icon: typeof ArrowUp, run?: () => void) =>
    can && run ? [{ label, icon: <Icon of={icon} />, onSelect: run }] : [];
  return [
    ...row(move?.canUp, "Move Up", ArrowUp, move?.onUp),
    ...row(move?.canDown, "Move Down", ArrowDown, move?.onDown),
    ...row(move?.canUp, "Move to Front", ArrowUpToLine, move?.onFront),
    ...row(move?.canDown, "Move to Back", ArrowDownToLine, move?.onBack),
  ];
};

/** The drag handle; focused, ↑ and ↓ move the row a place. */
export const Grip = (props: { drag: Drag }) => (
  <button
    type="button"
    aria-label="Reorder"
    title="Drag, or press ↑ or ↓, to reorder"
    ref={(el) => props.drag.grip(el)}
    class="grid size-8 touch-target cursor-grab touch-none place-items-center rounded-sm text-muted focus-visible:status-focused"
  >
    <Icon of={GripVertical} class="size-4" />
  </button>
);

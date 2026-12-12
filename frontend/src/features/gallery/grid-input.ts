import { useNavigate } from "@solidjs/router";
import { createSignal } from "solid-js";

import { displayUrl } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import { viewerPath } from "../viewer/link";
import {
  selecting,
  selection,
  setSelecting,
  setSelection,
  toggleSelected,
} from "./selection-state";
import { choices, choose, type Kind } from "./state";

/** A phone hold opens the menu: Kobalte's own long press waits 700 ms, so the hold dispatches the context menu sooner. */
const HOLD_MS = 400;

/**
 * One delegated set of handlers for every tile: a tap opens the viewer at once (or selects while
 * selecting), a phone hold opens the item menu, and the context menu acts on the tile it opened on.
 */
export function useGridInput(
  kind: () => Kind,
  item: (id: number) => StoreMedia | undefined,
  order: () => number[],
  focus: (id: number) => void,
  pin: (id: number) => void,
) {
  const navigate = useNavigate();
  const [target, setTarget] = createSignal<StoreMedia>();
  let held = false,
    last = 0;
  const onClick = (e: MouseEvent) => {
    const id = Number((e.target as HTMLElement).closest<HTMLElement>("[data-id]")?.dataset.id);
    if (!id || held) return void (held = false);
    if (selecting(kind()) || e.metaKey || e.ctrlKey) {
      setSelecting(kind(), true);
      if (e.shiftKey && last) {
        const ids = order(),
          a = ids.indexOf(last),
          b = ids.indexOf(id);
        setSelection(
          kind(),
          new Set([...selection(kind()), ...ids.slice(Math.min(a, b), Math.max(a, b) + 1)]),
        );
      } else toggleSelected(kind(), id);
      last = id;
      return;
    }
    navigate(viewerPath(item(id)!));
  };
  // Arrow keys step through the tiles in order; Enter and Space act as a tap.
  const arrows: Record<string, number> = {
    ArrowLeft: -1,
    ArrowUp: -1,
    ArrowRight: 1,
    ArrowDown: 1,
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const tile = e.target as HTMLElement;
    if (!tile.dataset.id) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      tile.click();
    } else if (arrows[e.key] && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      const ids = order(),
        next = ids[ids.indexOf(Number(tile.dataset.id)) + arrows[e.key]];
      if (!next) return;
      e.preventDefault();
      focus(next);
    }
  };
  // A phone hold opens the item menu (Kobalte's long press); the tap that ends it must not open the viewer.
  let hold = 0,
    sx = 0,
    sy = 0;
  // Two fingers or Ctrl with the wheel (a trackpad pinch) step the tile size.
  const fingers = new Map<number, { x: number; y: number }>();
  let span = 0,
    stepped = false;
  const gap = () => {
    const [a, b] = [...fingers.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  };
  // The tile under the pointer or pinch midpoint keeps its place on screen as the size changes.
  const step = (bigger: boolean, x: number, y: number) => {
    const id = Number(
      document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-id]")?.dataset.id,
    );
    if (id) pin(id);
    const sizes = ["s", "m", "l"] as const;
    const at = sizes.indexOf(choices(kind()).tile);
    choose(kind(), {
      tile: sizes[Math.min(2, Math.max(0, at + (bigger ? 1 : -1)))],
    });
  };
  let wheeled = 0;
  const onWheel = (e: WheelEvent) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    if (Date.now() - wheeled < 250) return;
    wheeled = Date.now();
    step(e.deltaY < 0, e.clientX, e.clientY);
  };
  // A press on an image starts reading the viewer's copy ahead of its click; a press that turns
  // into a scroll or pinch drops it.
  let warming: AbortController | undefined;
  const cool = () => warming?.abort();
  const warm = (e: PointerEvent) => {
    cool();
    const m = item(Number((e.target as HTMLElement).closest<HTMLElement>("[data-id]")?.dataset.id));
    if (!e.isPrimary || e.button !== 0 || e.metaKey || e.ctrlKey || selecting(kind())) return;
    if (m?.kind !== "image") return;
    const signal = (warming = new AbortController()).signal;
    fetch(displayUrl(m), { signal, priority: "high" })
      .then((r) => r.arrayBuffer())
      .catch(() => {});
  };
  const onPointerDown = (e: PointerEvent) => {
    warm(e);
    if (e.pointerType === "mouse") return;
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.size === 2) {
      span = gap();
      stepped = false;
      held = true;
      cool();
      return void clearTimeout(hold);
    }
    held = false;
    clearTimeout(hold);
    if (selecting(kind())) return e.stopPropagation();
    const id = Number((e.target as HTMLElement).closest<HTMLElement>("[data-id]")?.dataset.id);
    if (!id || !e.isPrimary) return;
    sx = e.clientX;
    sy = e.clientY;
    setTarget(item(id));
    const tile = e.target as HTMLElement;
    hold = window.setTimeout(() => {
      held = true;
      tile.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: sx,
          clientY: sy,
        }),
      );
    }, HOLD_MS);
  };
  const onPointerMove = (e: PointerEvent) => {
    if (fingers.has(e.pointerId)) fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.size === 2) {
      const ratio = gap() / span;
      if (!stepped && (ratio > 1.3 || ratio < 0.77)) {
        const [a, b] = [...fingers.values()];
        step(ratio > 1, (a.x + b.x) / 2, (a.y + b.y) / 2);
        stepped = true;
      }
      return;
    }
    if (Math.hypot(e.clientX - sx, e.clientY - sy) > 8) clearTimeout(hold);
  };
  const select = (m: StoreMedia) => {
    setSelecting(kind(), true);
    toggleSelected(kind(), m.id);
    last = m.id;
  };
  const onContextMenu = (e: MouseEvent) => {
    const id = Number((e.target as HTMLElement).closest<HTMLElement>("[data-id]")?.dataset.id);
    if (selecting(kind())) return;
    if (!id) return e.preventDefault();
    setTarget(item(id));
  };
  const lift = (e: PointerEvent) => {
    fingers.delete(e.pointerId);
    clearTimeout(hold);
  };
  const cancel = (e: PointerEvent) => {
    cool();
    lift(e);
  };
  return {
    target,
    select,
    handlers: {
      onClick,
      onKeyDown,
      onPointerDown,
      onPointerMove,
      onPointerUp: lift,
      onPointerCancel: cancel,
      onWheel,
      onContextMenu,
    },
  };
}

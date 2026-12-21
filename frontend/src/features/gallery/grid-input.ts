import { useNavigate } from "@solidjs/router";
import { createSignal } from "solid-js";

import { displayUrl } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import { pick } from "../../lib/pick";
import { viewerPath } from "../viewer/link";
import {
  selecting,
  selection,
  setSelecting,
  setSelection,
  toggleSelected,
} from "./selection-state";
import { choices, columnsOf, setColumns, type Kind } from "./state";

/**
 * One delegated set of handlers for every tile: a tap opens the viewer at once (or selects while
 * selecting), a pinch steps the tile size, and the context menu acts on the tile it opened on.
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
    if (selecting(kind()) || e.metaKey || e.ctrlKey || e.shiftKey) {
      setSelecting(kind(), true);
      setSelection(kind(), pick(selection(kind()), order(), id, last || undefined, e.shiftKey));
      last = id;
      return;
    }
    navigate(viewerPath(item(id)!), { scroll: false });
  };
  // A middle click opens the tile's viewer in a new tab, as a link's would.
  const onAuxClick = (e: MouseEvent) => {
    const id = Number((e.target as HTMLElement).closest<HTMLElement>("[data-id]")?.dataset.id);
    if (e.button !== 1 || !id || selecting(kind())) return;
    e.preventDefault();
    window.open(viewerPath(item(id)!), "_blank");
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
  // Two fingers or Ctrl with the wheel (a trackpad pinch) step the tile size.
  const fingers = new Map<number, { x: number; y: number }>();
  // The tap that ends a pinch must not open the viewer.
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
    setColumns(kind(), columnsOf(choices(kind())) + (bigger ? -1 : 1));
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
  // into a scroll or pinch drops it. A touch waits to hold still a moment (or lift) first, so the
  // start of a scroll reads nothing.
  let warming: AbortController | undefined;
  let waiting: { timer: number; m: StoreMedia } | undefined;
  const read = (m: StoreMedia) => {
    const signal = (warming = new AbortController()).signal;
    fetch(displayUrl(m), { signal, priority: "high" })
      .then((r) => r.arrayBuffer())
      .catch(() => {});
  };
  const settle = () => {
    if (!waiting) return;
    clearTimeout(waiting.timer);
    read(waiting.m);
    waiting = undefined;
  };
  const cool = () => {
    if (waiting) clearTimeout(waiting.timer);
    waiting = undefined;
    warming?.abort();
  };
  const warm = (e: PointerEvent) => {
    cool();
    const m = item(Number((e.target as HTMLElement).closest<HTMLElement>("[data-id]")?.dataset.id));
    if (!e.isPrimary || e.button !== 0 || e.metaKey || e.ctrlKey || selecting(kind())) return;
    if (m?.kind !== "image") return;
    if (e.pointerType === "mouse") return read(m);
    waiting = { m, timer: window.setTimeout(settle, 80) };
  };
  const onPointerDown = (e: PointerEvent) => {
    warm(e);
    if (e.pointerType === "mouse") return;
    // A swipe between pages takes its finger's lift with it, so the first finger down starts afresh.
    if (e.isPrimary) fingers.clear();
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.size === 2) {
      span = gap();
      stepped = false;
      held = true;
      return cool();
    }
    held = false;
    if (selecting(kind())) e.stopPropagation();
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
    }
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
  const lift = (e: PointerEvent) => fingers.delete(e.pointerId);
  const cancel = (e: PointerEvent) => {
    cool();
    lift(e);
  };
  return {
    target,
    select,
    handlers: {
      onClick,
      onAuxClick,
      onKeyDown,
      onPointerDown,
      onPointerMove,
      onPointerUp: (e: PointerEvent) => {
        lift(e);
        settle();
      },
      onPointerCancel: cancel,
      onWheel,
      onContextMenu,
    },
  };
}

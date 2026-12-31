import { useNavigate } from "@solidjs/router";
import { createSignal, onCleanup } from "solid-js";

import { studioFetch } from "../../../api/client";
import { displayUrl, shown } from "../../../api/media";
import type { StoreMedia } from "../../../api/types.gen";
import type { Kind, Scope } from "../../../app/gallery/gallery-state";
import {
  selecting,
  selection,
  setSelecting,
  setSelection,
  toggleSelected,
} from "../../../app/gallery/selected";
import { viewerPath } from "../../../app/viewer/viewer-link";
import { pinch } from "../../../lib/gestures/pinch";
import { burst } from "../../../lib/gestures/taps";
import { pick } from "../../../lib/lists/pick";
import { desktop } from "../../../lib/screen/viewport";
import { stacked } from "../../items/facts/stands-for";
import { columnsOf, setColumns } from "../layout/columns";
import { pile } from "../layout/pile";
import { togglePile } from "../tile/stack";

/** How long a phone's tap waits for a second, in milliseconds, before it opens, as a deck's does. */
const DOUBLE_TAP = 250;

/**
 * One delegated set of handlers for every tile: a click opens the viewer at once, as a phone's tap
 * does once no second one follows to like the item (or either selects while selecting), a pinch steps the tile size, and the context menu acts on the tile it opened on.
 */
export function useGridInput(
  kind: () => Scope,
  item: (id: number) => StoreMedia | undefined,
  order: () => number[],
  focus: (id: number) => void,
  pin: (id: number) => void,
  /** Opens an item in place of its own viewer address. */
  open: () => ((m: StoreMedia) => void) | undefined,
  /** Likes an item, or takes its like back, answering which; nothing where its tile has no Like now. */
  like: (m: StoreMedia) => boolean | undefined,
) {
  const navigate = useNavigate();
  const [target, setTarget] = createSignal<StoreMedia>();
  let held = false,
    last = 0;
  // A phone's first tap, until it opens its item or a second one likes it.
  let tapped: { id: number; timer: number } | undefined;
  const forget = () => {
    clearTimeout(tapped?.timer);
    tapped = undefined;
  };
  onCleanup(forget);
  const onClick = (e: MouseEvent) => {
    const id = Number((e.target as HTMLElement).closest<HTMLElement>("[data-id]")?.dataset.id);
    // A tile is a link the grid follows itself; a middle click opens it in a new tab.
    if (id) e.preventDefault();
    if (!id || held) return void (held = false);
    if (selecting(kind()) || e.metaKey || e.ctrlKey || e.shiftKey) {
      setSelecting(kind(), true);
      setSelection(kind(), pick(selection(kind()), order(), id, last || undefined, e.shiftKey));
      last = id;
      return;
    }
    const first = tapped?.id;
    forget();
    // A key's press on a tile counts no clicks, and opens at once, as a folded pile deals out.
    if (desktop() || !e.detail || folds(item(id)!)) return follow(item(id)!);
    if (first === id) {
      cool();
      const on = like(item(id)!);
      if (on !== undefined) burst(e.clientX, e.clientY, on);
      return;
    }
    const timer = window.setTimeout(() => {
      tapped = undefined;
      const m = item(id);
      if (m && !selecting(kind())) follow(m);
    }, DOUBLE_TAP);
    tapped = { id, timer };
  };
  /** Whether a press deals an item's pile out: once open it is an item like the rest, and its Close folds it. */
  const folds = (m: StoreMedia) => !open() && stacked(m) && pile(kind() as Kind)?.id !== m.id;
  const follow = (m: StoreMedia) => {
    const opens = open();
    if (opens) opens(m);
    else if (folds(m)) togglePile(m);
    else navigate(viewerPath(m), { scroll: false });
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
  // The tile under the pointer or pinch midpoint keeps its place on screen as the size changes.
  const step = (bigger: boolean, x: number, y: number) => {
    const id = Number(
      document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-id]")?.dataset.id,
    );
    if (id) pin(id);
    setColumns(kind(), columnsOf(kind()) + (bigger ? -1 : 1));
  };
  // Two fingers, or Ctrl (a trackpad pinch) or Cmd with the wheel, step the tile size.
  const zoom = pinch(step);
  // A press on an image starts reading the viewer's copy ahead of its click; a press that turns
  // into a scroll or pinch drops it. A touch waits to hold still a moment (or lift) first, so the
  // start of a scroll reads nothing.
  let warming: AbortController | undefined;
  let waiting: { timer: number; m: StoreMedia } | undefined;
  const read = (m: StoreMedia) => {
    const signal = (warming = new AbortController()).signal;
    studioFetch(displayUrl(shown(m)), { signal, priority: "high" })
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
    if ((e.target as Element).closest("button")) return;
    const m = item(Number((e.target as HTMLElement).closest<HTMLElement>("[data-id]")?.dataset.id));
    if (!e.isPrimary || e.button !== 0 || e.metaKey || e.ctrlKey || selecting(kind())) return;
    if (m?.kind !== "image") return;
    if (e.pointerType === "mouse") return read(m);
    waiting = { m, timer: window.setTimeout(settle, 80) };
  };
  const onPointerDown = (e: PointerEvent) => {
    warm(e);
    if (e.pointerType === "mouse") return;
    // The tap that ends a pinch must not open the viewer.
    if (zoom.down(e)) {
      held = true;
      return cool();
    }
    held = false;
    if (selecting(kind())) e.stopPropagation();
  };
  const select = (m: StoreMedia) => {
    setSelecting(kind(), true);
    toggleSelected(kind(), m.id);
    last = m.id;
  };
  const onContextMenu = (e: MouseEvent) => {
    const id = Number((e.target as HTMLElement).closest<HTMLElement>("[data-id]")?.dataset.id);
    forget();
    if (selecting(kind())) return;
    if (!id) return e.preventDefault();
    setTarget(item(id));
  };
  const cancel = (e: PointerEvent) => {
    cool();
    zoom.lift(e);
  };
  return {
    target,
    select,
    handlers: {
      onClick,
      onKeyDown,
      onPointerDown,
      onPointerMove: zoom.move,
      onPointerUp: (e: PointerEvent) => {
        zoom.lift(e);
        settle();
      },
      onPointerCancel: cancel,
      onWheel: zoom.wheel,
      onContextMenu,
    },
  };
}

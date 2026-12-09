import { useNavigate } from "@solidjs/router";
import { createSignal } from "solid-js";

import type { Media } from "../../api/media";
import { burst, doubleTapper } from "../../lib/taps";
import { useRating } from "../../queries/media";
import { local } from "../settings/local";
import { viewerPath } from "../viewer/link";
import {
  selecting,
  selection,
  setSelecting,
  setSelection,
  toggleSelected,
  type Kind,
} from "./state";

const HOLD_MS = 700;

/**
 * One delegated set of handlers for every tile: a tap opens the viewer at once (or selects while
 * selecting), a phone hold opens the item menu, and the context menu acts on the tile it opened on.
 */
export function useGridInput(
  kind: Kind,
  item: (id: number) => Media | undefined,
  order: () => number[],
) {
  const navigate = useNavigate();
  const rating = useRating();
  const [target, setTarget] = createSignal<Media>();
  const isDouble = doubleTapper(220);
  let timer = 0,
    held = false,
    last = 0;
  const onClick = (e: MouseEvent) => {
    const id = Number((e.target as HTMLElement).closest<HTMLElement>("[data-id]")?.dataset.id);
    if (!id || held) return void (held = false);
    if (selecting(kind) || e.metaKey || e.ctrlKey) {
      setSelecting(kind, true);
      if (e.shiftKey && last) {
        const ids = order(),
          a = ids.indexOf(last),
          b = ids.indexOf(id);
        setSelection(
          kind,
          new Set([...selection(kind), ...ids.slice(Math.min(a, b), Math.max(a, b) + 1)]),
        );
      } else toggleSelected(kind, id);
      last = id;
      return;
    }
    const m = item(id)!,
      open = () => navigate(viewerPath(m));
    if (!local.doubleTapStar) return open();
    clearTimeout(timer);
    if (!isDouble(id)) return void (timer = window.setTimeout(open, 220));
    rating.star(m);
    burst(e.clientX, e.clientY, m.verdict !== "like");
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.key === "Enter" || e.key === " ") && (e.target as HTMLElement).dataset.id) {
      e.preventDefault();
      (e.target as HTMLElement).click();
    }
  };
  // A phone hold opens the item menu (Kobalte's long press); the tap that ends it must not open the viewer.
  let hold = 0,
    sx = 0,
    sy = 0;
  const onPointerDown = (e: PointerEvent) => {
    if (e.pointerType === "mouse") return;
    clearTimeout(hold);
    if (selecting(kind)) return e.stopPropagation();
    const id = Number((e.target as HTMLElement).closest<HTMLElement>("[data-id]")?.dataset.id);
    if (!id || !e.isPrimary) return;
    sx = e.clientX;
    sy = e.clientY;
    setTarget(item(id));
    hold = window.setTimeout(() => (held = true), HOLD_MS);
  };
  const onPointerMove = (e: PointerEvent) => {
    if (Math.hypot(e.clientX - sx, e.clientY - sy) > 8) clearTimeout(hold);
  };
  const select = (m: Media) => {
    setSelecting(kind, true);
    toggleSelected(kind, m.id);
    last = m.id;
  };
  const onContextMenu = (e: MouseEvent) => {
    const id = Number((e.target as HTMLElement).closest<HTMLElement>("[data-id]")?.dataset.id);
    if (!id || selecting(kind)) return e.preventDefault();
    setTarget(item(id));
  };
  return {
    target,
    select,
    handlers: {
      onClick,
      onKeyDown,
      onPointerDown,
      onPointerMove,
      onPointerUp: () => clearTimeout(hold),
      onPointerCancel: () => clearTimeout(hold),
      onContextMenu,
    },
  };
}

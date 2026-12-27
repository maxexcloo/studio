import { drag, HOLD_MS } from "./drag";

/**
 * Reorders a list by dragging `handle`, by touch or mouse: as the pointer passes over another of
 * the list's items (marked `data-order` with their place) the dragged one takes that place. With
 * `hold`, a touch drags only once held, so a swipe still scrolls. With `follow`, the item follows
 * the pointer instead, marked `data-dragging`, and takes the nearest place once let go: places are
 * measured as the drag starts, and each frame writes only its transform. Arrow keys move it one place.
 */
export function reorder(
  handle: HTMLElement,
  h: {
    at: () => number;
    move: (from: number, to: number) => void;
    hold?: boolean;
    follow?: boolean;
  },
) {
  let x = 0,
    y = 0,
    from = 0,
    to = 0,
    down = 0,
    item: HTMLElement | undefined,
    places: { order: number; x: number; y: number }[] = [];
  const held = () => performance.now() - down >= HOLD_MS;
  const settle = () => {
    if (!item) return;
    item.style.transform = "";
    delete item.dataset.dragging;
    item = undefined;
  };
  // A held touch takes its movement from the browser's scroll.
  if (h.hold)
    handle.addEventListener("touchmove", (e) => held() && e.preventDefault(), { passive: false });
  handle.addEventListener("keydown", (e) => {
    const by = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[e.key];
    if (!by || h.at() + by < 0) return;
    e.preventDefault();
    h.move(h.at(), h.at() + by);
  });
  drag(handle, {
    holder: h.follow ? undefined : () => handle.closest("[data-reorder]")!,
    start: (e) => {
      ({ clientX: x, clientY: y } = e);
      from = to = h.at();
      down = h.hold && e.pointerType === "touch" ? performance.now() : -Infinity;
      return true;
    },
    take: () => {
      // A touch that moves before it is held is a scroll, which a later hold leaves be.
      if (!held()) {
        down = Infinity;
        return false;
      }
      if (!h.follow) return true;
      places = [
        ...handle.closest("[data-reorder]")!.querySelectorAll<HTMLElement>("[data-order]"),
      ].map((el) => {
        const r = el.getBoundingClientRect();
        return { order: +el.dataset.order!, x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      item = handle.closest<HTMLElement>("[data-order]") ?? handle;
      item.dataset.dragging = "";
      return true;
    },
    move: (d) => {
      if (item) {
        item.style.transform = `translate(${d.x}px, ${d.y}px)`;
        const far = (p: (typeof places)[number]) => Math.hypot(p.x - x - d.x, p.y - y - d.y);
        to = places.reduce((a, b) => (far(b) < far(a) ? b : a)).order;
        return;
      }
      const over = document
        .elementFromPoint(x + d.x, y + d.y)
        ?.closest<HTMLElement>("[data-order]");
      const next =
        over && handle.closest("[data-reorder]")!.contains(over) ? +over.dataset.order! : from;
      if (next !== from) h.move(from, (from = next));
    },
    end: () => {
      if (!item) return;
      settle();
      if (to !== from) h.move(from, to);
    },
    cancel: settle,
  });
}

import { createSignal } from "solid-js";

let follow: ((id: number) => boolean) | undefined;
let reveal: ((id: number) => boolean) | undefined;
let pending: { timer: ReturnType<typeof setTimeout>; run: () => void } | undefined;
let wanted: { id: number; timer: ReturnType<typeof setTimeout> } | undefined;

const clearWanted = () => {
  if (!wanted) return;
  clearTimeout(wanted.timer);
  wanted = undefined;
};

/** Scrolls a rendered `[data-id]` tile in any view (Chat, Iterate, Runs, etc.) into view. */
function revealElement(id: number, focus: boolean) {
  const el = document.querySelector<HTMLElement>(
    `[data-id="${id}"]:not([inert] *, .page-view[data-hidden] *)`,
  );
  if (!el) return false;
  const r = el.getBoundingClientRect();
  const pane = el.closest<HTMLElement>(".pane");
  const bounds = pane ? pane.getBoundingClientRect() : { top: 56, bottom: innerHeight - 80 };
  if (r.top < bounds.top || r.bottom > bounds.bottom)
    el.scrollIntoView({ block: "center", behavior: "instant" });
  if (focus) {
    const target = el.matches("button, a, [tabindex]")
      ? el
      : (el.querySelector<HTMLElement>("button, a, [tabindex]") ?? el);
    target.focus({ preventScroll: true });
  }
  return true;
}

/** The gallery on screen registers how to bring a tile into view and focus it, and to follow the viewer. */
export const registerReveal = (run: (id: number) => boolean, track: (id: number) => boolean) => {
  follow = track;
  reveal = run;
  if (wanted) {
    const { id } = wanted;
    requestAnimationFrame(() => {
      if (reveal === run && run(id)) clearWanted();
    });
  }
  return () => {
    if (reveal === run) {
      follow = undefined;
      reveal = undefined;
    }
  };
};
/** Scrolls the item's tile into view instantly, without focusing it, once the viewer paging behind it pauses. */
export const followTile = (id: number, scoped = false) => {
  clearTimeout(pending?.timer);
  const run = () => {
    pending = undefined;
    if (!scoped && follow?.(id)) return;
    revealElement(id, false);
  };
  pending = { timer: setTimeout(run, 300), run };
};
/** Does so at once, as Back takes the viewer off a page it hasn't followed yet. */
export const followNow = () => {
  clearTimeout(pending?.timer);
  pending?.run();
};
const [lit, setLit] = createSignal<ReadonlySet<number>>(new Set());
let unlit: ReturnType<typeof setTimeout> | undefined;
let litOnReveal: number | undefined;

/** Whether a tile is picked out as just arrived. */
export const highlighted = (id: number) => lit().has(id);
/** Picks out tiles that just arrived for a few seconds. */
export function highlight(ids: number[]) {
  clearTimeout(unlit);
  setLit(new Set(ids));
  unlit = setTimeout(() => setLit(new Set<number>()), 4000);
}
/** Picks out the item's tile when it is next revealed, as the viewer opened on it closes. */
export const highlightOnReveal = (id: number) => {
  litOnReveal = id;
};

/** Scrolls the item's tile into view and focuses it, as the viewer does on close. */
export const revealTile = (id: number, scoped = false) => {
  clearTimeout(pending?.timer);
  pending = undefined;
  clearWanted();
  if (litOnReveal === id) highlight([id]);
  litOnReveal = undefined;
  if (!scoped && reveal?.(id)) return;
  if (revealElement(id, true)) return;
  if (!scoped) {
    wanted = {
      id,
      timer: setTimeout(clearWanted, 2000),
    };
  }
};

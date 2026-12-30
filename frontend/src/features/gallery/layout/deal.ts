// How a pile deals out and folds in the grid, loaded once the grid shows a pile (`grid/grid.tsx`).
import { animate, ENTER, FOLD, reducedMotion } from "../../../lib/screen/motion";
import type { Box, Cell, Layout } from "./layout";

/**
 * A pile dealing out or folding: every tile's box before, the layout after, the piles dealt out
 * before and after, and the tiles folding away.
 */
export type Motion = {
  from: Map<number, Box>;
  to: Layout;
  was?: number;
  now?: number;
  folded: Set<number>;
};

const boxes = (l: Layout) => new Map(l.resume.placed.map((p) => [p.cell.item.id, p.box]));
const dealtFrom = (cells: Cell[]) => cells.find((c) => c.from)?.from!.id;
/** Draws a tile at `to` over `from`, scaled from its top left corner. */
const over = (from: Box, to: Box) =>
  `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})`;

/** What moves from `prev` to `next`, when a pile deals out or folds between them. */
export function motionOf(prev: Layout, next: Layout): Motion | undefined {
  const was = dealtFrom(prev.resume.cells),
    now = dealtFrom(next.resume.cells);
  if (!prev.rows.length || was === now) return;
  return {
    from: boxes(prev),
    to: next,
    was,
    now,
    folded: new Set(prev.resume.cells.flatMap((c) => (c.from?.id === was ? [c.item.id] : []))),
  };
}

/**
 * Dealt out, a pile's tiles come off it into their places, as the tiles around them make room;
 * folded, the tiles around close up. With Reduce Motion the dealt tiles only fade in.
 */
export function deal(grid: HTMLElement, m: Motion, boxOf: (id: number) => Box | undefined) {
  const pile = m.now === undefined ? undefined : boxes(m.to).get(m.now),
    reduced = reducedMotion.matches;
  for (const el of grid.querySelectorAll<HTMLElement>(":scope > a[data-id]")) {
    const id = Number(el.dataset.id),
      box = boxOf(id),
      was = m.from.get(id);
    if (!box) continue;
    if (was && !reduced && (was.left !== box.left || was.top !== box.top))
      animate(
        el,
        { transform: [`translate(${was.left - box.left}px, ${was.top - box.top}px)`, "none"] },
        m.now ? ENTER : FOLD,
      );
    else if (!was && pile) {
      el.style.transformOrigin = "0 0";
      animate(
        el,
        reduced ? { opacity: [0, 1] } : { transform: [over(pile, box), "none"], opacity: [0, 1] },
        ENTER,
      );
    }
  }
}

/** A folded tile leaves at once, so a copy of it goes back under the pile and fades. */
export function putBack(grid: HTMLElement, m: Motion, el: HTMLElement, id: number) {
  const was = m.from.get(id),
    pile = m.was === undefined ? undefined : boxes(m.to).get(m.was);
  if (!m.folded.has(id) || !was || !pile) return;
  const copy = el.cloneNode(true) as HTMLElement;
  copy.inert = true;
  copy.ariaHidden = "true";
  copy.removeAttribute("data-id");
  copy.style.transformOrigin = "0 0";
  const top = grid.querySelector(`:scope > a[data-id="${m.was}"]`);
  if (top) top.before(copy);
  else grid.append(copy);
  for (const a of copy.getAnimations({ subtree: true })) a.finish();
  void animate(
    copy,
    reducedMotion.matches
      ? { opacity: [1, 0] }
      : { transform: ["none", over(pile, was)], opacity: [1, 1, 0] },
    FOLD,
  ).finished.then(() => copy.remove());
}

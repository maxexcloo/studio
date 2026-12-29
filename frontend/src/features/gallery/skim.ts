import { createSignal } from "solid-js";

/** Counts the scrolls of anything, each of which may have moved a tile from where it was measured. */
let scrolls = 0;
addEventListener("scroll", () => void scrolls++, { capture: true, passive: true });

/**
 * Where a mouse moved along a stacked tile's lower edge sits across it, from 0 at the left; undefined
 * anywhere else.
 */
export function useSkim(piled: () => boolean) {
  const [at, setAt] = createSignal<number>();
  // Measured as the mouse comes over it and again once the tile has moved under a resting mouse:
  // measuring at each move would lay the page out as often.
  let r: DOMRect | undefined,
    scrolled = 0;
  const enter = (e: PointerEvent) => {
    if (e.pointerType !== "mouse" || !piled()) return;
    r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    scrolled = scrolls;
  };
  const move = (e: PointerEvent) => {
    if (e.pointerType !== "mouse" || !piled()) return;
    if (!r || scrolled !== scrolls) enter(e);
    const low = e.clientY > r!.bottom - r!.height / 3;
    // Like and Dislike sit on that edge and keep the pointer for themselves.
    const on = low && !(e.target as HTMLElement).closest("button");
    setAt(on ? Math.min(0.999, Math.max(0, (e.clientX - r!.left) / r!.width)) : undefined);
  };
  const leave = () => {
    r = undefined;
    setAt(undefined);
  };
  return { at, enter, move, leave };
}

let follow: ((id: number) => void) | undefined;
let reveal: ((id: number) => void) | undefined;
let pending: ReturnType<typeof setTimeout> | undefined;

/** The gallery on screen registers how to bring a tile into view and focus it, and to follow the viewer. */
export const registerReveal = (run: (id: number) => void, track: (id: number) => void) => {
  follow = track;
  reveal = run;
  return () => {
    if (reveal === run) {
      follow = undefined;
      reveal = undefined;
    }
  };
};
/** Scrolls the item's tile into view instantly, without focusing it, once the viewer paging behind it pauses. */
export const followTile = (id: number) => {
  clearTimeout(pending);
  pending = setTimeout(() => follow?.(id), 300);
};
/** Scrolls the item's tile into view and focuses it, as the viewer does on close. */
export const revealTile = (id: number) => {
  clearTimeout(pending);
  reveal?.(id);
};

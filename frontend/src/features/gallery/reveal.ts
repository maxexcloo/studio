let follow: ((id: number) => void) | undefined;
let reveal: ((id: number) => void) | undefined;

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
/** Scrolls the item's tile into view instantly, without focusing it, as the viewer pages behind it. */
export const followTile = (id: number) => follow?.(id);
/** Scrolls the item's tile into view and focuses it, as the viewer does on close. */
export const revealTile = (id: number) => reveal?.(id);

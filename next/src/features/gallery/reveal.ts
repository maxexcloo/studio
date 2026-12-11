let reveal: ((id: number) => void) | undefined;

/** The gallery on screen registers how to bring a tile into view and focus it. */
export const registerReveal = (run: (id: number) => void) => {
  reveal = run;
  return () => {
    if (reveal === run) reveal = undefined;
  };
};
/** Scrolls the item's tile into view and focuses it, as the viewer does on close. */
export const revealTile = (id: number) => reveal?.(id);

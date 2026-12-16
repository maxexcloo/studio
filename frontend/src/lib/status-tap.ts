/** What a status-bar tap scrolls to the top: the page's scroller, then each open layer's. */
export const tops: (() => HTMLElement | undefined)[] = [];

/** Lets a status-bar tap scroll this to the top while its owner shows. */
export function scrollsOnStatusTap(scroller: () => HTMLElement | undefined) {
  tops.push(scroller);
  return () => void tops.splice(tops.indexOf(scroller), 1);
}

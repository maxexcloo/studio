/** Scrolls a surface back to its top, as tapping a phone's status bar does: its scroll owners. */
export function scrollToTop(root: Element, smooth: boolean) {
  const behavior = smooth ? "smooth" : "instant";
  for (const owner of root.querySelectorAll("[data-scroll-owner]"))
    owner.scrollTo({ top: 0, behavior });
}

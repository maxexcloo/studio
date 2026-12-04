/** What a framed page (Redlib's bridge) listens for to scroll back to its top. */
export const scrollTopMessage = "studio:scroll-top";

/**
 * Scrolls a surface back to its top, as tapping a phone's status bar does: its scroll owners
 * (`data-scroll-owner`), and the pages framed within it, asked by `scrollTopMessage`.
 */
export function scrollToTop(root: Element, smooth: boolean) {
  const behavior = smooth ? "smooth" : "instant";
  for (const owner of root.querySelectorAll("[data-scroll-owner]"))
    owner.scrollTo({ top: 0, behavior });
  for (const frame of root.querySelectorAll<HTMLIFrameElement>("iframe[src]"))
    if (frame.getClientRects().length && URL.canParse(frame.src))
      frame.contentWindow?.postMessage(
        { type: scrollTopMessage, smooth },
        new URL(frame.src).origin,
      );
}

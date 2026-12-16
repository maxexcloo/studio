import { createSignal } from "solid-js";

const [owned, setOwned] = createSignal(false);

/**
 * Whether a page scrolls with the window now. On a phone a page can make the document its scroller,
 * so iOS's status-bar tap, momentum and rubber-banding are the browser's own. The contract:
 * - The page calls `scrollWithWindow()` while it shows and runs the cleanup it returns when it hides.
 *   That sets `data-scroll="document"` on the root, which unlocks html and body and takes the rest
 *   of the app out of the flow (`theme/overrides.css`). One page owns the window at a time.
 * - Its content is in normal flow and at least the screen tall; an element with the `pane` utility
 *   stops scrolling on its own then, so the same markup serves desktop's panes.
 * - Its bars are sticky or fixed and pad for `env(safe-area-inset-*)` themselves.
 * - It reads and sets its position through the window (`scrollY`, `scrollTo`, the window's `scroll`
 *   event), or `documentScroller()` where an element is wanted, and restores its own position
 *   when it shows again; the window starts at the top.
 */
export const windowScrolls = owned;

/** The element whose scroll is the window's. */
export const documentScroller = () => document.scrollingElement as HTMLElement;

/** Makes the document the showing page's scroller; returns the cleanup that hands it back. */
export function scrollWithWindow() {
  const root = document.documentElement;
  root.dataset.scroll = "document";
  setOwned(true);
  scrollTo(0, 0);
  return () => {
    delete root.dataset.scroll;
    setOwned(false);
    // Back where the status-bar tap's parking keeps it on iOS (lib/status-tap-ios.ts), else the top.
    scrollTo(0, "statusTap" in root.dataset ? 1 : 0);
  };
}

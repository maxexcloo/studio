/**
 * A click on a link Studio follows itself: a plain one runs `go` in place of the browser's
 * navigation, while a modified or middle click and the context or long-press menu stay the
 * browser's (a new tab, say). While `own` holds, as selecting, every click is Studio's.
 */
export function follow(e: MouseEvent, go: () => void, own?: boolean) {
  if (!own && (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) return;
  e.preventDefault();
  go();
}

/** Keeps a press on a control inside a link (a tile's Like, say) from following the link. */
export const ownControls = (el: HTMLElement) =>
  el.addEventListener(
    "click",
    (e) => (e.target as Element).closest("a, button") !== el && e.preventDefault(),
    { capture: true },
  );

/** An address within this app, read as the browser would follow it; nothing for any other. */
export const appPath = (to: string | undefined, origin = location.origin) =>
  to?.startsWith("/") && URL.canParse(to, origin) && new URL(to, origin).origin === origin
    ? to
    : undefined;

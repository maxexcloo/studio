type Reader = {
  listeners: Set<(top: number) => void>;
  once: ((top: number) => void)[];
  frame: number;
};

const readers = new WeakMap<HTMLElement, Reader>();

function readerOf(el: HTMLElement) {
  let r = readers.get(el);
  if (!r) {
    const reader: Reader = (r = { listeners: new Set(), once: [], frame: 0 });
    // The document scroller's scroll events fire on the window.
    (el === document.scrollingElement ? window : el).addEventListener(
      "scroll",
      () => schedule(el, reader),
      { passive: true },
    );
    readers.set(el, r);
  }
  return r;
}

function schedule(el: HTMLElement, r: Reader) {
  r.frame ||= requestAnimationFrame(() => {
    r.frame = 0;
    const top = el.scrollTop;
    for (const run of r.listeners) run(top);
    for (const run of r.once.splice(0)) run(top);
  });
}

/**
 * Calls `run` with the scroller's offset once a frame while it scrolls. Every scroll handler shares
 * the one read, taken in the frame rather than between the DOM updates a scroll makes, so none forces
 * a layout of its own. Returns the unsubscribe.
 */
export function onScrollFrame(el: HTMLElement, run: (top: number) => void) {
  const r = readerOf(el);
  r.listeners.add(run);
  return () => void r.listeners.delete(run);
}

/** Calls `run` once with the scroller's offset, read in the next frame. */
export function nextScrollFrame(el: HTMLElement, run: (top: number) => void) {
  const r = readerOf(el);
  r.once.push(run);
  schedule(el, r);
}

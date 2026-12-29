// Whether an element can be seen: on a visible tab, at least half in view, and not beneath a
// viewer, dialog, sheet, screen or another page. One set of observers serves everything watched.

/** Layers that cover what lies beneath them; menus and popups don't. */
const COVERS =
  ".pswp, [role=dialog]:not([inert], [inert] *), [role=alertdialog]:not([inert], [inert] *)";

type Listener = (seen: boolean) => void;
type Watch = { inView: boolean; seen: boolean; listeners: Set<Listener> };
const watched = new Map<Element, Watch>();
let frame = 0;

function check() {
  frame = 0;
  const covers = document.hidden ? [] : [...document.querySelectorAll(COVERS)];
  // A dialog closing is made inert before it leaves.
  covers.forEach(holdersOf);
  for (const [el, w] of watched) {
    holdersOf(el);
    const seen =
      !document.hidden &&
      w.inView &&
      !el.closest("[inert], .page-view[data-hidden]") &&
      // A layer opened later lies over one opened before it, and over the page.
      !covers.some(
        (c) =>
          !c.contains(el) && !!(el.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING),
      );
    if (seen === w.seen) continue;
    w.seen = seen;
    for (const change of w.listeners) change(seen);
  }
}
const later = () => (frame ||= requestAnimationFrame(check));

const views = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      const w = watched.get(e.target);
      if (w) w.inView = e.intersectionRatio >= 0.5;
    }
    check();
  },
  { threshold: 0.5 },
);
// Layers mount on the body and leave it. What hides an element, or takes a layer out of the way, is
// set on what holds them, so only those are watched: watching the whole page heard of every change.
const layers = new MutationObserver(later);
const holders = new MutationObserver(later);
let held = new WeakSet<Element>();

/** Watches an element and all that holds it for being hidden, once each. */
function holdersOf(el: Element) {
  for (let at: Element | null = el; at && !held.has(at); at = at.parentElement) {
    // One not yet on the page has holders still to come.
    if (!at.isConnected) return;
    held.add(at);
    holders.observe(at, { attributeFilter: ["inert", "data-hidden"] });
  }
}

/**
 * Calls `change` as the element leaves sight and comes back: scrolled half out of view, covered by
 * a viewer, dialog, sheet or another page, or its tab hidden. It counts as seen until found
 * otherwise. Multiple callers may watch the same element. Returns what stops watching.
 */
export function watchSeen(el: Element, change: Listener) {
  if (!watched.size) {
    document.addEventListener("visibilitychange", check);
    layers.observe(document.body, { childList: true });
  }
  let entry = watched.get(el);
  if (entry) {
    entry.listeners.add(change);
    if (!entry.seen) change(false);
  } else {
    entry = { inView: true, seen: true, listeners: new Set([change]) };
    watched.set(el, entry);
    views.observe(el);
    later();
  }
  return () => {
    const current = watched.get(el);
    if (!current) return;
    current.listeners.delete(change);
    if (current.listeners.size > 0) return;
    views.unobserve(el);
    watched.delete(el);
    if (watched.size) return;
    document.removeEventListener("visibilitychange", check);
    layers.disconnect();
    holders.disconnect();
    held = new WeakSet();
  };
}

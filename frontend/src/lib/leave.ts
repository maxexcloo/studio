import { onCleanup, onSettled } from "solid-js";

import { reducedMotion } from "../theme/motion";

/**
 * Plays an overlay's exit on its own nodes once its owner has unmounted them, so it leaves the
 * same way however it closes: its Close, a choice, a route change or Back. Render it inside the
 * overlay's portal. The unmounted nodes go back to the end of the body, inert, at the scroll
 * offsets they had and at rest, until `play`'s animations end.
 */
export function Leave(props: {
  nodes: () => (HTMLElement | undefined)[];
  play: () => Promise<unknown>[];
}) {
  const offsets = new Map<Element, number>();
  const scrolled = (e: Event) => {
    const el = e.target as Element;
    if (el instanceof Element) offsets.set(el, el.scrollTop);
  };
  onSettled(() => {
    for (const root of props.nodes()) root?.addEventListener("scroll", scrolled, true);
  });
  onCleanup(() => {
    const roots = props.nodes().filter((n): n is HTMLElement => !!n);
    if (!roots.length || reducedMotion.matches) return;
    for (const root of roots) {
      root.inert = true;
      root.style.pointerEvents = "none";
      document.body.append(root);
    }
    for (const [el, top] of offsets) el.scrollTop = top;
    // Going back in starts their CSS entrances over, which would hide them for a frame.
    for (const root of roots)
      for (const a of root.getAnimations({ subtree: true }))
        if (a instanceof CSSAnimation) a.cancel();
    void Promise.allSettled(props.play()).then(() => roots.forEach((root) => root.remove()));
  });
  return null;
}

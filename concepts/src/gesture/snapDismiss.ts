// Swipe-to-dismiss on a native scroll-snap container. The container scrolls between a
// transparent spacer and the content; the platform supplies tracking, momentum, rubber-band
// and snapping. Once the content has been fully visible, leaving the viewport means dismissed.

export type SnapDismissOptions = {
  /** The element that must stay in view; usually the sheet or the media frame. */
  content: HTMLElement;
  onDismiss: () => void;
  scroller: HTMLElement;
};

const motion = () =>
  matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";

export function attachSnapDismiss({ content, onDismiss, scroller }: SnapDismissOptions) {
  let shown = false;
  const observer = new IntersectionObserver(
    ([entry]) => {
      if (entry?.isIntersecting) shown = true;
      else if (shown) onDismiss();
    },
    // Shrunk by a pixel so a sheet resting exactly below the edge counts as gone.
    { root: scroller, rootMargin: "-1px", threshold: 0 },
  );
  observer.observe(content);
  return () => observer.disconnect();
}

/** Scrolls a snap container to an offset, animated unless the user prefers reduced motion. */
export function snapTo(
  scroller: HTMLElement,
  offset: number,
  { animate = true, axis = "y" }: { animate?: boolean; axis?: "x" | "y" } = {},
) {
  scroller.scrollTo({
    behavior: animate ? motion() : "instant",
    [axis === "x" ? "left" : "top"]: offset,
  });
}

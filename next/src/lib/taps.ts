/** Returns true when a tap on the same key follows the last one within `ms`. */
export function doubleTapper(ms = 300) {
  let last = 0,
    lastKey: unknown;
  return (key?: unknown) => {
    const now = performance.now(),
      double = now - last < ms && key === lastKey;
    last = double ? 0 : now;
    lastKey = key;
    return double;
  };
}

/** A star that pops at a point; DOM-only so nothing re-renders. */
export function burst(x: number, y: number, on: boolean) {
  const el = document.createElement("div");
  el.className = "pointer-events-none fixed z-[90] -mt-8 -ml-8 size-16 text-(--star)";
  el.style.cssText = `left:${x}px;top:${y}px;animation:burst .5s ease-out forwards`;
  el.innerHTML = `<svg viewBox="0 0 24 24" fill="${on ? "currentColor" : "none"}" stroke="currentColor" stroke-width="1.5"><path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01z"/></svg>`;
  el.addEventListener("animationend", () => el.remove());
  document.body.append(el);
}

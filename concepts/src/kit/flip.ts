// Shared-element transitions: animate an element between its own box and another rect with a
// transform only, timed by the motion tokens (instant under reduced motion). Exits hold their
// end state until the element unmounts; entrances end on the natural state.

function token(name: string) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

export function motion(duration = "--duration-base", easing = "--ease-standard") {
  return { duration: Number.parseFloat(token(duration)) || 0, easing: token(easing) || "ease" };
}

function transformTo(element: Element, rect: DOMRect) {
  const box = element.getBoundingClientRect();
  const scale = Math.max(rect.width / box.width, rect.height / box.height);
  const x = rect.left + rect.width / 2 - (box.left + box.width / 2);
  const y = rect.top + rect.height / 2 - (box.top + box.height / 2);
  return `translate(${x}px, ${y}px) scale(${scale})`;
}

/** Plays `element` growing from `rect` into its own place, or shrinking back into `rect`. */
export function flip(element: Element, rect: DOMRect, direction: "in" | "out") {
  const from = { transform: transformTo(element, rect) };
  const to = { transform: "none" };
  const frames = direction === "in" ? [from, to] : [to, from];
  return element.animate(frames, { ...motion(), fill: direction === "out" ? "forwards" : "none" })
    .finished;
}

/** Fades an element in or out with the same timing as `flip`. */
export function fade(element: Element, direction: "in" | "out") {
  const frames =
    direction === "in" ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 1 }, { opacity: 0 }];
  return element.animate(frames, { ...motion(), fill: direction === "out" ? "forwards" : "none" })
    .finished;
}

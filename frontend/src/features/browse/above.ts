/**
 * Hears when `el`'s top in what scrolls it may have moved, or its width has changed: `el` itself
 * getting wider or narrower, or anything before it on the way up to `within` changing height, coming
 * or going. `el` growing, as each page makes a list do, moves nothing and isn't told, as measuring
 * then would lay out the page again. Returns the undo.
 */
export function watchAbove(el: Element, within: () => Element, moved: () => void) {
  const sizes = new Map<Element, number>();
  let rooted = false;
  const tree = new MutationObserver(() => find());
  const resize = new ResizeObserver((entries) => {
    let told = false;
    for (const { target, borderBoxSize } of entries) {
      const size = target === el ? borderBoxSize[0]!.inlineSize : borderBoxSize[0]!.blockSize;
      told ||= sizes.get(target) !== size;
      sizes.set(target, size);
      // One that left reports once more, without a size.
      if (target.isConnected) continue;
      resize.unobserve(target);
      sizes.delete(target);
    }
    // It can be built before it is attached, so what lies above it is found once it has a size.
    if (!rooted) find();
    if (told) moved();
  });
  function find() {
    const top = within();
    if (!top.contains(el)) return;
    for (let at = el; at !== top; at = at.parentElement!) {
      if (!rooted) tree.observe(at.parentElement!, { childList: true });
      for (let s = at.previousElementSibling; s; s = s.previousElementSibling)
        if (!sizes.has(s)) {
          sizes.set(s, -1);
          resize.observe(s);
        }
    }
    rooted = true;
  }
  resize.observe(el);
  return () => {
    resize.disconnect();
    tree.disconnect();
  };
}

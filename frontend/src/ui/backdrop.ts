/**
 * A backdrop's own tap-out listener. iOS sends no click for a tap on a non-interactive element
 * unless the element itself listens, so Kobalte's document-level dismissal never fires there. The
 * press must start on the backdrop: a click released over it after a menu closed under the
 * pointer is not a tap on it.
 */
export const tapOut = (close: () => void) => (el: HTMLElement) => {
  let pressed = false;
  el.addEventListener("pointerdown", () => (pressed = true));
  el.addEventListener("click", () => {
    if (pressed) close();
    pressed = false;
  });
};

/**
 * Swallows the click that ends the current press, wherever it lands. A phone sends a tap's mouse
 * events and click after the touch has ended, so a control that acts sooner and goes away (a menu
 * row picked on pointerup) would leave them to whatever lay beneath. The next press or key
 * disarms it, so a press that ends without a click leaves the next one alone.
 */
export function swallowClick() {
  const done = new AbortController();
  const options = { capture: true, signal: done.signal };
  const swallow = (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === "click") done.abort();
  };
  for (const type of ["mousedown", "mouseup", "click"])
    document.addEventListener(type, swallow, options);
  for (const type of ["pointerdown", "keydown"])
    document.addEventListener(type, () => done.abort(), options);
}

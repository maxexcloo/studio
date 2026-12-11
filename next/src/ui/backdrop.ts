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

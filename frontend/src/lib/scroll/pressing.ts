/**
 * Tells whether something in `el` is pressed, so a view that follows its end can stay still meanwhile:
 * moved mid-press, what is pressed would slip from under the pointer and the tap would be lost. `over`
 * runs once a press has ended and the click that follows it has landed, and `down` as one starts. `stop`
 * undoes it.
 */
export function watchPress(el: HTMLElement, over: () => void, down?: () => void) {
  let pressed = false,
    frame = 0;
  const press = (e: PointerEvent) => {
    cancelAnimationFrame(frame);
    pressed = e.button === 0;
    if (pressed) down?.();
  };
  const lift = () => {
    if (!pressed) return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      pressed = false;
      over();
    });
  };
  // A menu held open, or a drag or scroll the browser takes over, sends no release of its own.
  const lifts = ["pointerup", "pointercancel", "contextmenu"];
  el.addEventListener("pointerdown", press);
  for (const type of lifts) addEventListener(type, lift, { capture: true });
  return {
    pressed: () => pressed,
    stop: () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("pointerdown", press);
      for (const type of lifts) removeEventListener(type, lift, { capture: true });
    },
  };
}

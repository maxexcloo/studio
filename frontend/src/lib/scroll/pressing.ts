/**
 * Tells whether something in `el` is pressed, so a view that follows its end can stay still meanwhile:
 * moved mid-press, what is pressed would slip from under the pointer and the tap would be lost. `over`
 * runs once a press has ended and the click that follows it has landed, told whether `pressed` held
 * anything back, as a scroll that began as a press is not to be cut short for nothing. `down` runs as a
 * press starts, and `stop` undoes it all.
 */
export function watchPress(el: HTMLElement, over: (held: boolean) => void, down?: () => void) {
  let pressed = false,
    held = false,
    frame = 0;
  const press = (e: PointerEvent) => {
    if (e.button) return;
    cancelAnimationFrame(frame);
    pressed = true;
    down?.();
  };
  const lift = () => {
    if (!pressed) return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const waited = held;
      pressed = held = false;
      over(waited);
    });
  };
  // A menu held open, or a drag or scroll the browser takes over, sends no release of its own.
  const lifts = ["pointerup", "pointercancel", "contextmenu"];
  el.addEventListener("pointerdown", press);
  for (const type of lifts) addEventListener(type, lift, { capture: true });
  return {
    pressed: () => {
      held ||= pressed;
      return pressed;
    },
    stop: () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("pointerdown", press);
      for (const type of lifts) removeEventListener(type, lift, { capture: true });
    },
  };
}

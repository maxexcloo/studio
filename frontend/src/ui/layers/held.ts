import { attached } from "../../lib/screen/ref";

/**
 * Keeps an element's height as its `--held`: its height now or, while `tall` holds, the tallest it
 * has been since, which a `min-height` then holds it to as its content shrinks. `paused` leaves the
 * last one be.
 */
export const holdHeight = (tall: () => boolean, paused: () => boolean) =>
  attached((el: HTMLElement) => {
    let held = 0;
    const observer = new ResizeObserver(() => {
      if (paused()) return;
      held = tall() ? Math.max(held, el.offsetHeight) : el.offsetHeight;
      el.style.setProperty("--held", `${held}px`);
    });
    observer.observe(el);
    return () => observer.disconnect();
  });

import { createSignal } from "solid-js";

const [scrolling, setScrolling] = createSignal(false);
let timer = 0;
addEventListener(
  "scroll",
  () => {
    setScrolling(true);
    clearTimeout(timer);
    timer = window.setTimeout(() => setScrolling(false), 300);
  },
  { capture: true, passive: true },
);

/** Whether anything is scrolling, until a moment after it stops. */
export { scrolling };

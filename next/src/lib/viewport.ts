import { createSignal } from "solid-js";

const wide = matchMedia("(min-width: 768px)");
const [desktop, setDesktop] = createSignal(wide.matches);
wide.addEventListener("change", () => setDesktop(wide.matches));
export { desktop };

/**
 * Sizes the app to the visual viewport so composers and sheets sit above the iOS keyboard.
 * `--visual-viewport-height` is the variable HeroUI's drawer already reads.
 */
export function trackKeyboard() {
  const vv = window.visualViewport!;
  const root = document.documentElement.style;
  const sync = () => {
    root.setProperty("--visual-viewport-height", `${vv.height}px`);
    root.setProperty("--vvtop", `${vv.offsetTop}px`);
    root.setProperty("--kb", `${Math.max(0, innerHeight - vv.height - vv.offsetTop)}px`);
  };
  vv.addEventListener("resize", sync, { passive: true });
  vv.addEventListener("scroll", sync, { passive: true });
  sync();
}

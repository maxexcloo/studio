import { createSignal } from "solid-js";

/** Phones: narrow screens, and short touch screens up to 1000 px wide held sideways (not iPads). */
const phone = matchMedia(
  "(max-width: 47.99rem), (pointer: coarse) and (max-height: 30em) and (max-width: 62.5em)",
);
const [desktop, setDesktop] = createSignal(!phone.matches);
/** Mirrors the answer on the root, where the `md:` and `max-md:` variants read it. */
const sync = () => {
  setDesktop(!phone.matches);
  document.documentElement.toggleAttribute("data-phone", phone.matches);
};
phone.addEventListener("change", sync);
sync();
export { desktop };

export const ios =
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

/** The installed iOS or iPadOS app, where an edge swipe is Back and leaves the app. */
export const installedIos =
  ios &&
  (matchMedia("(display-mode: standalone)").matches ||
    (navigator as { standalone?: boolean }).standalone === true);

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

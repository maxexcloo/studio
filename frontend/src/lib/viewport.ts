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

// Wider than a phone held upright, whose keyboard also leaves it wider than it is tall.
const landscape = matchMedia("(orientation: landscape) and (min-width: 30em)");
const [turned, setTurned] = createSignal(landscape.matches);
landscape.addEventListener("change", () => setTurned(landscape.matches));
/** A phone held sideways. */
export const sideways = () => !desktop() && turned();

/** Room for a list beside a page with a composer of its own, as the `lg:` variant reads it: not phones or portrait tablets. */
const wideQuery = matchMedia("(width >= 64rem)");
const [wide, setWide] = createSignal(wideQuery.matches);
wideQuery.addEventListener("change", () => setWide(wideQuery.matches));
export { wide };

/** A touch screen with no pointer that hovers, so most likely no keyboard either. */
export const touchOnly = matchMedia("(pointer: coarse) and (hover: none)").matches;

/** iOS and iPadOS, in Safari or installed, where an edge swipe is Back. */
export const ios =
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

/** Running as the installed app rather than in a browser tab. */
export const standalone =
  matchMedia("(display-mode: standalone)").matches ||
  (navigator as { standalone?: boolean }).standalone === true;

const [keyboard, setKeyboard] = createSignal(false);
/** The on-screen keyboard is up: it has taken a quarter or more of the tallest the page has been at this width. */
export { keyboard };

/**
 * Sizes the app to the visual viewport so composers and sheets sit above the iOS keyboard.
 * `--visual-viewport-height` is read by modals, sheets and the shell.
 */
export function trackKeyboard() {
  const vv = window.visualViewport!;
  const root = document.documentElement.style;
  // Written only when changed: each write restyles the whole page, and the viewport scrolls often.
  let last = "";
  let width = 0;
  let full = 0;
  const sync = () => {
    const now = `${vv.height} ${vv.offsetTop} ${innerHeight}`;
    if (now === last) return;
    last = now;
    root.setProperty("--visual-viewport-height", `${vv.height}px`);
    root.setProperty("--vvtop", `${vv.offsetTop}px`);
    // Only what a keyboard or its bar covers: iOS moves the viewport as a scroll bounces past an end
    // too, and what sits above the keyboard mustn't follow that.
    const covered = innerHeight - vv.height;
    root.setProperty(
      "--kb",
      `${covered > 40 ? Math.max(0, covered - Math.max(0, vv.offsetTop)) : 0}px`,
    );
    // Turning the phone starts the measure again.
    if (vv.width !== width) full = 0;
    width = vv.width;
    full = Math.max(full, vv.height);
    setKeyboard(vv.height < full * 0.75);
  };
  vv.addEventListener("resize", sync, { passive: true });
  vv.addEventListener("scroll", sync, { passive: true });
  sync();
  // iOS moves the page beneath an open keyboard as it scrolls, and a box fixed above the keyboard
  // trails after it, so dragging anywhere but the box closes the keyboard, as in Messages.
  document.addEventListener(
    "touchmove",
    (e) => {
      const field = document.activeElement;
      const dock = field instanceof HTMLElement && field.closest(".composer-dock");
      if (keyboard() && dock && !dock.contains(e.target as Node)) field.blur();
    },
    { passive: true },
  );
}

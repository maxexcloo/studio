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

/**
 * Inside Studio Web (`apple-web/`), whose own bars, menus and alerts stand in for these, which hide
 * (`lib/host.ts`).
 */
export const hosted = / StudioWeb\//.test(navigator.userAgent);
document.documentElement.toggleAttribute("data-hosted", hosted);

/** Running as the installed app rather than in a browser tab. */
export const standalone =
  hosted ||
  matchMedia("(display-mode: standalone)").matches ||
  (navigator as { standalone?: boolean }).standalone === true;

/** Shown inside the native app, which opens Administration and set-up here with its own way back and nothing beneath. */
export const inApp = / StudioApp\//.test(navigator.userAgent);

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
  // Written individually only when changed: each :root write restyles the document, and iOS
  // visualViewport fires scroll on every rubber-band bounce even with the keyboard closed.
  let lastHeight = "";
  let lastTop = "";
  let lastKb = "";
  let width = 0;
  let full = 0;
  let frame = 0;
  const sync = () => {
    frame = 0;
    const height = `${vv.height}px`;
    if (height !== lastHeight) {
      lastHeight = height;
      root.setProperty("--visual-viewport-height", height);
    }
    const covered = innerHeight - vv.height;
    const zoomed = (vv.scale ?? 1) > 1.01;
    // Only follow vv.offsetTop while the keyboard is up or the page is pinch-zoomed; otherwise
    // rubber-band bounces at the top/bottom would trigger full-document style recalcs every frame.
    const top = covered > 40 || zoomed ? `${vv.offsetTop}px` : "0px";
    if (top !== lastTop) {
      lastTop = top;
      root.setProperty("--vvtop", top);
    }
    // Only what a keyboard or its bar covers: iOS moves the viewport as a scroll bounces past an end
    // too, and what sits above the keyboard mustn't follow that.
    const kb = `${covered > 40 ? Math.max(0, covered - Math.max(0, vv.offsetTop)) : 0}px`;
    if (kb !== lastKb) {
      lastKb = kb;
      root.setProperty("--kb", kb);
    }
    // Turning the phone starts the measure again.
    if (vv.width !== width) full = 0;
    width = vv.width;
    full = Math.max(full, vv.height);
    setKeyboard(vv.height < full * 0.75);
  };
  const onScroll = () => {
    // Follow the visual viewport without a frame's lag while the keyboard is open.
    if (innerHeight - vv.height > 40) {
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      sync();
      return;
    }
    frame ||= requestAnimationFrame(sync);
  };
  vv.addEventListener("resize", sync, { passive: true });
  vv.addEventListener("scroll", onScroll, { passive: true });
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

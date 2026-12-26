import { attached } from "../lib/ref";

/** A no-bounce spring as a CSS `linear()` easing: it settles to within 0.1% by its end. */
const settle = `linear(${Array.from({ length: 21 }, (_, i) => {
  const t = (i / 20) * 9.23;
  return i === 20 ? 1 : (1 - (1 + t) * Math.exp(-t)).toFixed(4);
}).join(", ")})`;

/** The theme's durations in ms, as `--duration-fast`, `-base`, `-open` and `-settle` in `tokens.css`. */
const FAST = 110,
  BASE = 160,
  OPEN = 200,
  SETTLE = 250;
const OUT = "var(--ease-out)";

/** What opens over the page comes in, as a dialog does. */
export const ENTER = { duration: OPEN, easing: OUT };
/** What goes back under something else, seen all the way: evenly, not gone in its first frames. */
export const FOLD = { duration: SETTLE, easing: "ease-in-out" };
/** A sheet slides in on the spring and out a little faster. */
export const SLIDE_IN = { duration: SETTLE, easing: settle };
export const SLIDE_OUT = { duration: OPEN, easing: OUT };
/** A firmer spring for drags that settle on a snap point. */
export const SNAP = { duration: 280, easing: settle };

const device = matchMedia("(prefers-reduced-motion: reduce)");
const setting = () => document.documentElement.dataset.motion;
/** Whether motion is off, by the device or by Appearance's Animations. */
export const reducedMotion = {
  get matches() {
    return device.matches || setting() === "off";
  },
};

/** How long animations take beside Standard: Appearance's Fast halves them. */
export const motionScale = () => (setting() === "fast" ? 0.5 : 1);

// The theme's easings, each read once: reading one recalculates the whole document's style.
const easings = new Map<string, string>();

/**
 * Animates `el` with the Web Animations API, leaving it styled as the last keyframe, at the speed
 * Animations sets. An easing
 * may name a custom property, as the theme's are, which Element.animate can't read itself.
 */
export function animate(
  el: Element,
  keyframes: Record<string, string[] | number[]>,
  options: { duration: number; easing?: string },
) {
  const style = (el as HTMLElement).style;
  for (const [k, v] of Object.entries(keyframes)) style.setProperty(k, String(v.at(-1)));
  const easing = options.easing?.replace(/^var\((--[\w-]+)\)$/, (_, name: string) => {
    if (!easings.has(name))
      easings.set(name, getComputedStyle(document.documentElement).getPropertyValue(name).trim());
    return easings.get(name)!;
  });
  return el.animate(keyframes, { duration: options.duration * motionScale(), easing });
}

/** Fades in an element that stays mounted as the view it shows changes, as `animate-view-enter` does a new one. */
export function fadeIn(el: Element) {
  if (reducedMotion.matches) return;
  animate(el, { opacity: [0, 1] }, { duration: FAST, easing: OUT });
}

const fading = new WeakSet<HTMLElement>();

/** Fades `els` out, as a layer or screen closing, then runs `done`, which unmounts them. */
export function fadeOut(els: (Element | null | undefined)[], done: () => void) {
  const shown = els.filter((el): el is HTMLElement => el instanceof HTMLElement);
  // Already closing: a second Escape or button tap while fading must not run `done` again.
  if (shown.some((el) => fading.has(el))) return;
  if (reducedMotion.matches || !shown.length) return done();
  for (const el of shown) {
    fading.add(el);
    el.style.pointerEvents = "none";
  }
  const out = { duration: FAST, easing: OUT };
  void Promise.allSettled(shown.map((el) => animate(el, { opacity: [1, 0] }, out).finished)).then(
    () => {
      for (const el of shown) fading.delete(el);
      done();
    },
  );
}

/**
 * Fades out a copy of `el` as Solid removes it, which it does at once and before cleanup runs. Only
 * for a layer pinned to the screen (a portal's `fixed` wrapper), so the copy lands where it stood.
 */
export function fadeOutCopy(el: Element | undefined) {
  if (reducedMotion.matches || !el) return;
  const copy = el.cloneNode(true) as HTMLElement;
  copy.inert = true;
  copy.ariaHidden = "true";
  document.body.append(copy);
  // Inserted again, the copy would replay its own entrance.
  for (const a of copy.getAnimations({ subtree: true })) a.finish();
  void animate(copy, { opacity: [1, 0] }, { duration: FAST, easing: OUT }).finished.then(() =>
    copy.remove(),
  );
}

const sizing = (a: Animation) =>
  a instanceof CSSTransition && /size|height/.test(a.transitionProperty);
/** Whether `el` is still arriving or leaving: it or what holds it plays an entrance or an exit. */
const arriving = (el: Element) =>
  document
    .getAnimations()
    .some(
      (a) =>
        !(a instanceof CSSTransition) &&
        a.effect instanceof KeyframeEffect &&
        a.effect.target?.contains(el),
    );

/** How far down `box` a part inside it ends, before any transform. */
const depth = (part: HTMLElement, box: HTMLElement) => {
  let y = part.offsetHeight;
  for (let at: HTMLElement | null = part; at && at !== box; at = at.offsetParent as HTMLElement)
    y += at.offsetTop;
  return y;
};

/** Slides `el` to where it now is from `at`, a transform. */
const slideFrom = (el: HTMLElement, at: string) =>
  void animate(
    el,
    { transform: [at, "translate(0px, 0px)"] },
    { duration: BASE, easing: OUT },
  ).finished.then(
    () => (el.style.transform = ""),
    () => {},
  );

function resize(el: HTMLElement, sides: ("height" | "width")[]) {
  let depths = new Map<HTMLElement, number>();
  let last: Record<string, number> | undefined,
    running = false,
    screen = "";
  const observer = new ResizeObserver(([entry]) => {
    // Its own animation resizes it too; skip DOM reads when motion is off.
    if (running || reducedMotion.matches) return;
    const from = last;
    const { blockSize: height, inlineSize: width } = entry!.borderBoxSize[0]!;
    const to = (last = { height, width });
    const before = depths;
    depths = new Map(
      [...el.querySelectorAll<HTMLElement>("[data-rides]")]
        .filter((part) => part.offsetParent)
        .map((part) => [part, depth(part, el)]),
    );
    const was = screen;
    screen = `${innerWidth} ${visualViewport?.height}`;
    // Hidden or already closing, it has no size to move from or to.
    if (!from?.height || !height || was !== screen || el.closest("[data-closed], [inert]")) return;
    const moved = sides.filter((side) => Math.abs(to[side]! - from[side]!) >= 1);
    // A part inside opening by itself, as a disclosure does, already moves the box smoothly; a box
    // still opening takes its content's size at once, so it arrives whole rather than growing.
    if (!moved.length || el.getAnimations({ subtree: true }).some(sizing) || arriving(el)) return;
    running = true;
    for (const [part, y] of depths) {
      const was = before.get(part);
      if (was !== undefined && Math.abs(was - y) >= 1)
        slideFrom(part, `translate(0px, ${was - y}px)`);
    }
    // What has yet to fit is clipped as the box opens over it, but for a focus ring's width.
    const { height: h, width: w, overflow, overflowClipMargin } = el.style;
    el.style.overflow = "clip";
    el.style.overflowClipMargin = "0.25rem";
    const done = () => {
      Object.assign(el.style, { height: h, width: w, overflow, overflowClipMargin });
      running = false;
    };
    animate(
      el,
      Object.fromEntries(moved.map((side) => [side, [`${from[side]}px`, `${to[side]}px`]])),
      { duration: BASE, easing: OUT },
    ).finished.then(done, done);
  });
  observer.observe(el);
  return () => observer.disconnect();
}

/**
 * Grows and shrinks a box with its content rather than jumping, as `ref={fluid()}`: a composer, sheet or
 * card whose rows arrive, leave or wrap. Only its height animates, and never while the window
 * itself resizes, which the box follows at once. A part marked `data-rides`, such as the row at a
 * composer's foot, slides along from where it was rather than jumping or being cut off.
 */
export const fluid = () => attached((el: HTMLElement) => resize(el, ["height"]));

/** As `fluid`, for a box that sets its own width too, as a popup does. */
export const fluidBox = () => attached((el: HTMLElement) => resize(el, ["height", "width"]));

/**
 * Eases a row's items to their new places as others arrive, leave or change length, as `ref={glide()}`: those
 * that stay slide over, and new ones and those that change line fade in.
 */
export const glide = () =>
  attached((row: HTMLElement) => {
    let places = new Map<HTMLElement, { x: number; y: number }>();
    const read = () =>
      new Map(
        ([...row.children] as HTMLElement[])
          .filter((el) => el.offsetParent)
          .map((el) => [
            el,
            { x: el.offsetLeft - row.offsetLeft, y: el.offsetTop - row.offsetTop },
          ]),
      );
    const mutate = new MutationObserver(() => {
      if (reducedMotion.matches) return;
      const before = places;
      places = read();
      // Showing for the first time, or arriving with what holds it, it comes in whole.
      if (!before.size || !places.size || arriving(row)) return;
      for (const [el, { x, y }] of places) {
        const was = before.get(el);
        if (was?.y !== y) fadeIn(el);
        else if (was.x !== x) slideFrom(el, `translate(${was.x - x}px, 0px)`);
      }
    });
    mutate.observe(row, { childList: true, subtree: true, characterData: true });
    // The window's own changes are followed at once.
    const resized = new ResizeObserver(() => {
      if (!reducedMotion.matches) places = read();
    });
    resized.observe(row);
    return () => {
      mutate.disconnect();
      resized.disconnect();
    };
  });

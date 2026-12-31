import { attached } from "./ref";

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
/** How long a `Fold` takes to shut, as `.fold` does. */
export const FOLDING = BASE;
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
const easingOf = (easing: string) =>
  easing.replace(/^var\((--[\w-]+)\)$/, (_, name: string) => {
    if (!easings.has(name))
      easings.set(name, getComputedStyle(document.documentElement).getPropertyValue(name).trim());
    return easings.get(name)!;
  });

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
  const easing = options.easing && easingOf(options.easing);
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
  // A phone's layer hides the app beneath, so a fade would end on an empty screen.
  const covering = document.documentElement.dataset.scroll === "layer";
  if (reducedMotion.matches || covering || !shown.length) return done();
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
function arriving(el: Element) {
  // Up from it rather than over the document's animations, which are every spinner and sheen there is.
  for (let at: Element | null = el; at; at = at.parentElement)
    if (at.getAnimations().some((a) => !(a instanceof CSSTransition))) return true;
  return false;
}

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

function resize(el: HTMLElement) {
  let depths = new Map<HTMLElement, number>();
  let screen = "";
  const observer = new ResizeObserver(() => {
    if (reducedMotion.matches) return;
    const parts = [...el.querySelectorAll<HTMLElement>("[data-rides]")].filter(
      (part) => part.offsetParent,
    );
    const before = depths;
    depths = new Map(parts.map((part) => [part, depth(part, el)]));
    const was = screen;
    screen = `${innerWidth} ${visualViewport?.height}`;
    if (was !== screen || !before.size || !parts.length) return;
    // A part inside opening by itself, as a disclosure does, already moves the rest smoothly.
    if (el.getAnimations({ subtree: true }).some(sizing)) return;
    for (const [part, y] of depths) {
      const from = before.get(part);
      if (from !== undefined && Math.abs(from - y) >= 1)
        slideFrom(part, `translate(0px, ${from - y}px)`);
    }
  });
  observer.observe(el);
  return () => observer.disconnect();
}

/**
 * Eases what a box's changing content moves, as `ref={fluid()}`: a card whose rows arrive, leave or
 * wrap takes its new height at once, as animating it would lay out the page every frame, and a part
 * marked `data-rides`, such as the row at a composer's foot, slides along from where it was. Never
 * while the window itself resizes, which the box follows at once.
 */
export const fluid = () => attached(resize);

/**
 * Eases a row's items to their new places as others arrive or leave, as `ref={glide()}`: those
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
    const mutate = new MutationObserver((changes) => {
      for (const { addedNodes } of changes)
        for (const el of addedNodes) if (el instanceof Element) resized.observe(el);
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
    mutate.observe(row, { childList: true });
    // The window's own changes, and an item's words changing, are followed at once.
    const resized = new ResizeObserver(() => {
      if (!reducedMotion.matches) places = read();
    });
    for (const el of [row, ...row.children]) resized.observe(el);
    return () => {
      mutate.disconnect();
      resized.disconnect();
    };
  });

/** What moved a box that stands on its foot: it unfolded or folded, or what it holds was swapped above a foot that stays. */
export type Stood = "fold" | "swap" | undefined;

/**
 * Eases a box that stands on its foot, as the composer's dock does, to each new height by transforms
 * alone. It lays out at its new height at once: its `surface` stretches there from the height it
 * showed, its `content` slides with its top edge, and in a swap a `data-rides` row stays on the foot.
 * `why` says whether a change of height is one to ease; what is typed into it isn't.
 */
export function stand(
  box: HTMLElement,
  parts: () => { surface: HTMLElement; content: HTMLElement },
  why: () => Stood,
) {
  let height = 0,
    screen = "",
    moving: Animation[] = [];
  const stop = () => {
    for (const a of moving) a.cancel();
    moving = [];
    box.style.clipPath = "";
  };
  const observer = new ResizeObserver(() => {
    const was = height,
      seen = screen;
    height = box.offsetHeight;
    screen = `${innerWidth} ${innerHeight}`;
    if (was === height) return;
    // Asked only as the height changes, so a swap whose new height comes a resize later still slides.
    const by = why();
    if (!was || !height) return;
    const { surface, content } = parts();
    // Caught on its way, it goes on from where it is.
    const at = moving.length ? new DOMMatrix(getComputedStyle(content).transform).m42 : 0;
    stop();
    if (!by || seen !== screen || reducedMotion.matches) return;
    const from = height - (was - at);
    if (Math.abs(from) < 1) return;
    // What slides past the foot is out of sight.
    box.style.clipPath = "inset(-100vh -100vw 0 -100vw)";
    const options = { duration: BASE * motionScale(), easing: easingOf(OUT) };
    const full = surface.offsetHeight;
    const slide = (el: Element, y: number) =>
      el.animate({ transform: [`translateY(${y}px)`, "translateY(0)"] }, options);
    const all = (moving = [
      slide(content, from),
      surface.animate({ transform: [`scaleY(${(full - from) / full})`, "scaleY(1)"] }, options),
      ...(by === "swap"
        ? [...content.querySelectorAll("[data-rides]")].map((el) => slide(el, -from))
        : []),
    ]);
    void Promise.all(all.map((a) => a.finished)).then(
      () => moving === all && stop(),
      () => {},
    );
  });
  observer.observe(box);
  return () => {
    observer.disconnect();
    stop();
  };
}

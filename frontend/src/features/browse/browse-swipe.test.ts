import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Listener = { fn: (e: unknown) => void; signal?: AbortSignal };

type MockNodeOptions = {
  tag?: string;
  attrs?: Record<string, string>;
  classes?: string[];
  clientWidth?: number;
  scrollWidth?: number;
  overflowX?: string;
  touchAction?: string;
  parent?: MockElement | null;
  position?: number;
};

class MockElement {
  tag: string;
  attrs: Record<string, string>;
  classes: Set<string>;
  clientWidth: number;
  scrollWidth: number;
  overflowX: string;
  touchAction: string;
  parentElement: MockElement | null;
  children: MockElement[] = [];
  isConnected = true;
  position: number;
  style: Record<string, string> = {
    transform: "",
    transformOrigin: "",
    transition: "",
    willChange: "",
  };
  private listeners = new Map<string, Listener[]>();

  constructor(opts: MockNodeOptions = {}) {
    this.tag = (opts.tag ?? "div").toLowerCase();
    this.attrs = { ...opts.attrs };
    this.classes = new Set(opts.classes ?? []);
    this.clientWidth = opts.clientWidth ?? 390;
    this.scrollWidth = opts.scrollWidth ?? this.clientWidth;
    this.overflowX = opts.overflowX ?? "visible";
    this.touchAction = opts.touchAction ?? "auto";
    this.parentElement = opts.parent ?? null;
    this.position = opts.position ?? 0;
    if (this.parentElement) this.parentElement.children.push(this);
  }

  hasAttribute(name: string) {
    return Object.prototype.hasOwnProperty.call(this.attrs, name);
  }

  contains(other: MockElement | null) {
    for (let el: MockElement | null = other; el; el = el.parentElement)
      if (el === this) return true;
    return false;
  }

  compareDocumentPosition(other: MockElement) {
    if (other.position > this.position) return 4; // DOCUMENT_POSITION_FOLLOWING
    if (other.position < this.position) return 2; // DOCUMENT_POSITION_PRECEDING
    return 0;
  }

  matches(selector: string): boolean {
    const parts: string[] = [];
    let depth = 0,
      start = 0;
    for (let i = 0; i < selector.length; i++) {
      const ch = selector[i];
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
      else if (ch === "," && depth === 0) {
        parts.push(selector.slice(start, i).trim());
        start = i + 1;
      }
    }
    parts.push(selector.slice(start).trim());
    return parts.some((part) => this.matchSingle(part));
  }

  private matchSingle(sel: string): boolean {
    if (sel === "video[controls]") return this.tag === "video" && this.hasAttribute("controls");
    if (sel === "[contenteditable]") return this.hasAttribute("contenteditable");
    if (sel === ".pswp") return this.classes.has("pswp");
    if (sel === ".popover:not([data-closed])")
      return this.classes.has("popover") && !this.hasAttribute("data-closed");
    if (sel === "[role=dialog]:not([inert], [inert] *)")
      return this.attrs.role === "dialog" && !this.closest("[inert]");
    if (sel.startsWith("[") && sel.endsWith("]")) {
      const inner = sel.slice(1, -1);
      const [k, v] = inner.split("=");
      return v === undefined ? this.hasAttribute(k!) : this.attrs[k!] === v;
    }
    return this.tag === sel;
  }

  closest(selector: string): MockElement | null {
    return ancestors(this).find((el) => el.matches(selector)) ?? null;
  }

  addEventListener(type: string, fn: (e: unknown) => void, opts?: { signal?: AbortSignal }) {
    if (opts?.signal?.aborted) return;
    const list = this.listeners.get(type) ?? [];
    const entry: Listener = { fn, signal: opts?.signal };
    list.push(entry);
    this.listeners.set(type, list);
    opts?.signal?.addEventListener("abort", () => {
      const cur = this.listeners.get(type);
      if (cur)
        this.listeners.set(
          type,
          cur.filter((x) => x !== entry),
        );
    });
  }

  listening(type: string) {
    return this.listeners.get(type)?.length ?? 0;
  }

  dispatch(type: string, event: Record<string, unknown>) {
    // Bubble from target up to root, matching real DOM touch event dispatch.
    for (const node of ancestors(this)) {
      for (const l of node.listeners.get(type)?.slice() ?? []) l.fn(event);
    }
  }
}

function ancestors(start: MockElement) {
  const path: MockElement[] = [];
  for (let el: MockElement | null = start; el; el = el.parentElement) path.push(el);
  return path;
}

let overlays: MockElement[] = [];
let frames: ((t: number) => void)[] = [];
let now = 1000;

vi.stubGlobal("matchMedia", () => ({ matches: false }));
vi.stubGlobal("innerWidth", 390);
// A touch screen, whatever window another test file left behind.
vi.stubGlobal("window", { ontouchstart: null });
afterAll(() => void vi.unstubAllGlobals());
vi.stubGlobal("getComputedStyle", (el: MockElement) => ({
  overflowX: el.overflowX,
  touchAction: el.touchAction,
}));
vi.stubGlobal("document", {
  documentElement: { dataset: {} },
  querySelectorAll: (selector: string) => overlays.filter((el) => el.matches(selector)),
});
vi.stubGlobal("requestAnimationFrame", (fn: (t: number) => void) => {
  frames.push(fn);
  return frames.length;
});
vi.stubGlobal("cancelAnimationFrame", () => {
  frames = [];
});

const { adjacentStep, browseSwipe, dragOffset } = await import("./browse-swipe");
const { EDGE } = await import("../../lib/gestures/page-pan");

function flushFrames(stepMs = 200, max = 30) {
  for (let i = 0; i < max && frames.length; i++) {
    now += stepMs;
    const batch = frames;
    frames = [];
    for (const fn of batch) fn(now);
  }
}

function touchEvent(
  target: MockElement,
  points: { x: number; y: number }[],
  timeStamp: number,
  cancelable = true,
) {
  let prevented = false;
  return {
    target,
    touches: points.map((p) => ({ clientX: p.x, clientY: p.y })),
    timeStamp,
    cancelable,
    preventDefault() {
      prevented = true;
    },
    get defaultPrevented() {
      return prevented;
    },
  };
}

function swipeGesture(
  target: MockElement,
  moves: { x: number; y: number; t: number; extraTouches?: { x: number; y: number }[] }[],
) {
  const first = moves[0]!;
  const start = touchEvent(target, [{ x: first.x, y: first.y }], first.t);
  target.dispatch("touchstart", start);
  let lastMove: ReturnType<typeof touchEvent> | undefined;
  for (let i = 1; i < moves.length; i++) {
    const m = moves[i]!;
    const pts = [{ x: m.x, y: m.y }, ...(m.extraTouches ?? [])];
    lastMove = touchEvent(target, pts, m.t);
    target.dispatch("touchmove", lastMove);
    flushFrames(16, 1);
  }
  const endPt = moves.at(-1)!;
  const end = touchEvent(target, [], endPt.t + 10);
  target.dispatch("touchend", end);
  return { start, lastMove, end };
}

beforeEach(() => {
  overlays = [];
  frames = [];
  now = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("adjacentStep & dragOffset", () => {
  it("steps one tab left or right past threshold or on a flick, clamped at the ends", () => {
    expect(adjacentStep(0, 3, -150, 0, 390)).toBe(1);
    expect(adjacentStep(0, 3, -50, -600, 390)).toBe(1);
    expect(adjacentStep(0, 3, 200, 900, 390)).toBe(0);
    expect(adjacentStep(1, 3, 150, 0, 390)).toBe(-1);
    expect(adjacentStep(1, 3, -80, 0, 390)).toBe(0);
    expect(adjacentStep(1, 3, -180, 600, 390)).toBe(0);
    expect(adjacentStep(2, 3, -200, -900, 390)).toBe(0);
    expect(adjacentStep(2, 3, 50, 600, 390)).toBe(-1);
    expect(adjacentStep(0, 1, -200, -900, 390)).toBe(0);
  });

  it("rubber-bands more firmly at the first and last tabs than toward an adjacent tab", () => {
    const free = Math.abs(dragOffset(-160, 390, true));
    const clamped = Math.abs(dragOffset(-160, 390, false));
    expect(clamped).toBeGreaterThan(0);
    expect(clamped).toBeLessThan(free);
  });
});

describe("browseSwipe", () => {
  const civitai = [{ value: "models" }, { value: "images" }, { value: "videos" }] as const;
  const reddit = [
    { value: "all" },
    { value: "media" },
    { value: "posts" },
    { value: "images" },
    { value: "videos" },
  ] as const;

  it("steps smoothly between adjacent tabs on Civitai and Reddit and syncs the indicator", () => {
    const screen = new MockElement({ attrs: { role: "dialog", "data-screen": "" }, position: 10 });
    overlays.push(screen);
    const pane = new MockElement({ parent: screen, clientWidth: 390, position: 11 });
    const card = new MockElement({ parent: pane, clientWidth: 390, position: 12 });
    const indicator = new MockElement({ position: 5 });

    let current = "models";
    const changes: string[] = [];
    const ctrl = browseSwipe(
      pane as unknown as HTMLElement,
      () => ({
        value: current,
        options: civitai,
        onChange: (next) => {
          current = next;
          changes.push(next);
        },
      }),
      { indicator: () => indicator as unknown as HTMLElement },
    );

    // Swipe left from Models -> Images.
    swipeGesture(card, [
      { x: 260, y: 200, t: 1000 },
      { x: 240, y: 200, t: 1020 },
      { x: 80, y: 202, t: 1120 },
    ]);
    expect(changes).toEqual(["images"]);
    expect(indicator.style.transform).toBe("translateX(100%)");
    expect(indicator.style.transition).toBe("");
    flushFrames();
    expect(pane.style.transform).toBe("");

    // Swipe right back from Images -> Models.
    swipeGesture(card, [
      { x: 100, y: 200, t: 2000 },
      { x: 120, y: 200, t: 2020 },
      { x: 280, y: 200, t: 2120 },
    ]);
    expect(changes).toEqual(["images", "models"]);
    expect(indicator.style.transform).toBe("translateX(0%)");
    ctrl.destroy();

    // Reddit's 5 tabs step cleanly too.
    overlays = [];
    const redditPane = new MockElement({ clientWidth: 390 });
    let show = "media";
    const redditChanges: string[] = [];
    const redditCtrl = browseSwipe(redditPane as unknown as HTMLElement, () => ({
      value: show,
      options: reddit,
      onChange: (next) => {
        show = next;
        redditChanges.push(next);
      },
    }));
    swipeGesture(redditPane, [
      { x: 260, y: 200, t: 3000 },
      { x: 240, y: 200, t: 3015 },
      { x: 170, y: 200, t: 3055 },
    ]);
    expect(redditChanges).toEqual(["posts"]);
    redditCtrl.destroy();
  });

  it("respects the 24 px edge guard and clamps past the first and last options", () => {
    const pane = new MockElement({ clientWidth: 390 });
    let current = "models";
    const onChange = vi.fn((next: string) => {
      current = next;
    });
    const ctrl = browseSwipe(pane as unknown as HTMLElement, () => ({
      value: current,
      options: civitai,
      onChange,
    }));

    // Left edge (< 24 px) and right edge (> innerWidth - 24 px) are ignored.
    swipeGesture(pane, [
      { x: EDGE - 4, y: 200, t: 1000 },
      { x: 200, y: 200, t: 1080 },
    ]);
    swipeGesture(pane, [
      { x: 390 - EDGE + 4, y: 200, t: 1200 },
      { x: 120, y: 200, t: 1280 },
    ]);
    expect(onChange).not.toHaveBeenCalled();

    // Swiping right at the first option rubber-bands and returns without changing tab.
    swipeGesture(pane, [
      { x: 100, y: 200, t: 1400 },
      { x: 120, y: 200, t: 1420 },
      { x: 300, y: 200, t: 1500 },
    ]);
    expect(onChange).not.toHaveBeenCalled();
    flushFrames();
    expect(pane.style.transform).toBe("");

    // Swiping left at the last option also clamps and never wraps.
    current = "videos";
    swipeGesture(pane, [
      { x: 300, y: 200, t: 1600 },
      { x: 280, y: 200, t: 1620 },
      { x: 80, y: 200, t: 1700 },
    ]);
    expect(onChange).not.toHaveBeenCalled();
    flushFrames();
    expect(pane.style.transform).toBe("");
    ctrl.destroy();
  });

  it("ignores interactive controls, swipe decks, overlays, touch-action blocks and horizontal scrollers", () => {
    const pane = new MockElement({ clientWidth: 390, position: 10 });
    const onChange = vi.fn();
    const ctrl = browseSwipe(pane as unknown as HTMLElement, () => ({
      value: "images",
      options: civitai,
      onChange,
    }));

    const swipeOn = (el: MockElement, t0: number) =>
      swipeGesture(el, [
        { x: 260, y: 200, t: t0 },
        { x: 240, y: 200, t: t0 + 20 },
        { x: 80, y: 200, t: t0 + 100 },
      ]);

    // Interactive controls.
    const controls = [
      new MockElement({ parent: pane, tag: "input" }),
      new MockElement({ parent: pane, tag: "textarea" }),
      new MockElement({ parent: pane, tag: "select" }),
      new MockElement({ parent: pane, tag: "canvas" }),
      new MockElement({ parent: pane, tag: "audio" }),
      new MockElement({ parent: pane, tag: "video", attrs: { controls: "" } }),
      new MockElement({ parent: pane, attrs: { contenteditable: "true" } }),
    ];
    controls.forEach((el, i) => swipeOn(el, 1000 + i * 200));

    // Opt-out and swipe-deck elements.
    const noPageSwipe = new MockElement({ parent: pane, attrs: { "data-no-page-swipe": "" } });
    const deck = new MockElement({ parent: pane, attrs: { "data-swipe-deck": "" } });
    const deckCard = new MockElement({ parent: deck });
    swipeOn(noPageSwipe, 3000);
    swipeOn(deckCard, 3200);

    // Ancestor touch-action: none and touch-action: pan-x.
    const touchNone = new MockElement({ parent: pane, touchAction: "none" });
    const touchPanX = new MockElement({ parent: pane, touchAction: "pan-x" });
    swipeOn(touchNone, 3400);
    swipeOn(touchPanX, 3600);

    // Scrollable horizontal strip (e.g. InlineGallery or overflowing chip row).
    const hScroller = new MockElement({
      parent: pane,
      overflowX: "auto",
      clientWidth: 320,
      scrollWidth: 640,
    });
    const hChild = new MockElement({ parent: hScroller, clientWidth: 320 });
    swipeOn(hChild, 3800);

    // Active overlays: PhotoSwipe viewer, open popover, modal dialog.
    const pswp = new MockElement({ classes: ["pswp"], position: 20 });
    overlays = [pswp];
    swipeOn(pane, 4000);
    expect(onChange).not.toHaveBeenCalled();

    const popover = new MockElement({ classes: ["popover"], position: 21 });
    overlays = [popover];
    swipeOn(pane, 4200);
    expect(onChange).not.toHaveBeenCalled();

    const modal = new MockElement({ attrs: { role: "dialog" }, position: 22 });
    overlays = [modal];
    swipeOn(pane, 4400);
    expect(onChange).not.toHaveBeenCalled();

    // Closed popover, inert dialog, and an earlier background screen do NOT block swipe.
    const closedPopover = new MockElement({
      classes: ["popover"],
      attrs: { "data-closed": "" },
      position: 23,
    });
    const inertModal = new MockElement({
      attrs: { role: "dialog", inert: "" },
      position: 24,
    });
    const backgroundScreen = new MockElement({
      attrs: { role: "dialog", "data-screen": "" },
      position: 1,
    });
    overlays = [closedPopover, inertModal, backgroundScreen];

    // Non-overflowing horizontal container (e.g. single-image gallery) also allows swipe.
    const nonOverflowing = new MockElement({
      parent: pane,
      overflowX: "auto",
      clientWidth: 320,
      scrollWidth: 320,
    });
    swipeOn(nonOverflowing, 4600);
    expect(onChange).toHaveBeenCalledExactlyOnceWith("videos");
    ctrl.destroy();
  });

  it("stays armed for the next swipe after a scroll whose tile has left the page, or that the system took", () => {
    const pane = new MockElement({ clientWidth: 390 });
    const ctrl = browseSwipe(pane as unknown as HTMLElement, () => ({
      value: "images",
      options: civitai,
      onChange: () => {},
    }));
    expect(pane.listening("touchmove")).toBe(1);
    const tile = new MockElement({ parent: pane });
    tile.dispatch("touchstart", touchEvent(tile, [{ x: 200, y: 200 }], 1000));
    tile.dispatch("touchmove", touchEvent(tile, [{ x: 200, y: 260 }], 1020));
    expect(pane.listening("touchmove")).toBe(0);
    tile.parentElement = null;
    tile.dispatch("touchend", touchEvent(tile, [], 1040));
    expect(pane.listening("touchmove")).toBe(1);

    const other = new MockElement({ parent: pane });
    other.dispatch("touchstart", touchEvent(other, [{ x: 200, y: 200 }], 2000));
    other.dispatch("touchcancel", touchEvent(other, [], 2020));
    expect(pane.listening("touchmove")).toBe(1);
    ctrl.destroy();
  });

  it("cancels cleanly on multi-touch pinch zoom without changing pages", () => {
    const pane = new MockElement({ clientWidth: 390 });
    const onChange = vi.fn();
    let pinching = false;
    const ctrl = browseSwipe(
      pane as unknown as HTMLElement,
      () => ({ value: "images", options: civitai, onChange }),
      { disabled: () => pinching },
    );

    // Second finger lands mid-drag -> pan cancels and resets without switching tabs.
    swipeGesture(pane, [
      { x: 260, y: 200, t: 1000 },
      { x: 230, y: 200, t: 1020 },
      { x: 180, y: 200, t: 1040, extraTouches: [{ x: 120, y: 220 }] },
    ]);
    flushFrames();
    expect(onChange).not.toHaveBeenCalled();
    expect(pane.style.transform).toBe("");

    // Active pinch flag blocks starting a swipe too.
    pinching = true;
    swipeGesture(pane, [
      { x: 260, y: 200, t: 1200 },
      { x: 230, y: 200, t: 1220 },
      { x: 60, y: 200, t: 1300 },
    ]);
    expect(onChange).not.toHaveBeenCalled();
    ctrl.destroy();
  });
});

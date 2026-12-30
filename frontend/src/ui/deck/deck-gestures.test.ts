import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { pan } from "../../lib/gestures/drag";
import { holdClick } from "../layers/backdrop";
import { pullDetails } from "./deck-gestures";

// Tests run without a DOM, and these gestures only need events and a few of an element's parts.
class El extends EventTarget {
  style: Record<string, string> = {};
  captured = false;
  constructor(private button = false) {
    super();
  }
  setPointerCapture() {
    this.captured = true;
  }
  closest(selector: string) {
    return this.button && selector.includes("button") ? this : null;
  }
}
type At = [x: number, y: number];
let clock = 0;
const fire = (on: EventTarget, type: string, more: object = {}) => {
  const e = Object.defineProperty(new Event(type, { cancelable: true }), "timeStamp", {
    value: clock,
  });
  on.dispatchEvent(Object.assign(e, more));
  return e;
};
const asBar = (el: El) => el as unknown as HTMLElement;
/** Whether a click on `el` gets through to what lies in it. */
const clicks = (el: El) => !fire(el, "click").cancelBubble;

beforeAll(() => {
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => (run(), 0));
  vi.stubGlobal("cancelAnimationFrame", () => {});
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => (clock = 0));

describe("pullDetails", () => {
  /** Presses the bar, on a button or beside one, and moves `to` in steps over `ms`. */
  function press(to: At, { pointerType = "touch", button = true, ms = 120 } = {}) {
    const bar = new El(button),
      open = vi.fn();
    pullDetails(asBar(bar), { start: () => true, open });
    const at = (i: number) => ({
      isPrimary: true,
      button: 0,
      pointerId: 1,
      pointerType,
      clientX: (to[0] * i) / 6,
      clientY: (to[1] * i) / 6,
    });
    fire(bar, "pointerdown", at(0));
    for (let i = 1; i <= 6; i++) {
      clock += ms / 6;
      fire(window, "pointermove", at(i));
    }
    fire(window, "pointerup", at(6));
    return { captured: bar.captured, clicked: clicks(bar), opened: open.mock.calls.length };
  }
  const tapped = { captured: false, clicked: true, opened: 0 };

  it.each(["mouse", "touch", "pen"])(
    "leaves a %s press that drifts on a button its click",
    (pointerType) => {
      for (const to of [
        [14, 0],
        [-14, 3],
        [40, 0],
        [0, 14],
        [0, 60],
        [2, -14],
      ] as At[])
        expect(press(to, { pointerType }), `${to}`).toEqual(tapped);
    },
  );

  it("never takes a mouse, however far up it goes", () => {
    expect(press([0, -120], { pointerType: "mouse" })).toEqual(tapped);
  });

  it("opens Details for a pull or a flick up, from a button or beside one", () => {
    const pulled = { captured: true, clicked: false, opened: 1 };
    for (const button of [true, false]) {
      expect(press([4, -80], { button, ms: 600 })).toEqual(pulled);
      expect(press([0, -30], { button, ms: 60 })).toEqual(pulled);
    }
  });
});

describe("pan", () => {
  /** Whether a touch moving `dx` sideways is taken as a swipe, whose tap then never comes. */
  function swiped(dx: number, button: boolean) {
    const target = new El(button),
      take = vi.fn(() => true);
    pan(asBar(target), { start: () => true, take, move() {}, end() {}, cancel() {} });
    const touches = (clientX: number) => ({ touches: [{ clientX, clientY: 0 }] });
    fire(target, "touchstart", touches(100));
    fire(target, "touchmove", touches(100 + dx));
    const ended = fire(target, "touchend", { touches: [] });
    expect(ended.defaultPrevented).toBe(take.mock.calls.length > 0);
    return ended.defaultPrevented;
  }

  it("leaves a thumb drifting on a bar's button its tap, and still swipes from there", () => {
    expect(swiped(14, true)).toBe(false);
    expect(swiped(-14, true)).toBe(false);
    expect(swiped(20, true)).toBe(true);
    expect(swiped(10, false)).toBe(true);
  });
});

describe("holdClick", () => {
  it("swallows only the click that ends the hold, and none after the next press", () => {
    const el = new El(),
      { hold } = holdClick(asBar(el));
    expect(clicks(el)).toBe(true);
    hold();
    expect(clicks(el)).toBe(false);
    expect(clicks(el)).toBe(true);
    // A hold that ended without a click.
    hold();
    fire(el, "pointerdown");
    expect(clicks(el)).toBe(true);
  });
});

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Read as the theme's motion loads, so the stub comes before the import.
vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
const { FAR, release, swipe } = await import("./deck-swipe");
afterAll(() => vi.unstubAllGlobals());

const still = { vx: 0, vy: 0 };

describe("release", () => {
  it("commits a drag past the threshold the way it leans", () => {
    expect(release({ x: FAR + 1, y: 20, ...still })).toBe("right");
    expect(release({ x: -FAR - 1, y: -20, ...still })).toBe("left");
    expect(release({ x: 20, y: FAR + 1, ...still })).toBe("down");
  });

  it("springs back short of the threshold", () => {
    expect(release({ x: FAR - 1, y: 0, ...still })).toBeUndefined();
    expect(release({ x: 0, y: FAR - 1, ...still })).toBeUndefined();
  });

  it("commits a short flick its way, but not one flicked back", () => {
    expect(release({ x: 40, y: 0, vx: 0.8, vy: 0 })).toBe("right");
    expect(release({ x: 40, y: 0, vx: -0.8, vy: 0 })).toBeUndefined();
    expect(release({ x: 0, y: 40, vx: 0, vy: 0.8 })).toBe("down");
  });

  it("opens the details for a pull up, never a verdict", () => {
    expect(release({ x: 0, y: -FAR / 2 - 1, ...still })).toBe("details");
    expect(release({ x: 0, y: -FAR * 3, ...still })).toBe("details");
    expect(release({ x: 0, y: -FAR / 2 + 1, ...still })).toBeUndefined();
  });
});

// Tests run without a DOM, and a swipe only needs events and a few of an element's parts.
class El extends EventTarget {
  style = { removeProperty() {} };
  closest = () => null;
  querySelectorAll = () => [];
  setPointerCapture() {}
}

describe("swipe", () => {
  beforeAll(() => {
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("requestAnimationFrame", (run: () => void) => (run(), 0));
    vi.stubGlobal("cancelAnimationFrame", () => {});
  });
  const fire = (on: EventTarget, type: string, more: object = {}) => {
    const e = Object.assign(new Event(type, { cancelable: true }), more);
    on.dispatchEvent(e);
    return e;
  };

  /** Drags a card to `x`, `y` in ten steps, locked during those of `locked`, and says what came of it. */
  function dragged(x: number, y: number, locked: (step: number) => boolean) {
    const stage = new El(),
      card = new El(),
      did: string[] = [];
    let step = 0;
    swipe(stage as unknown as HTMLElement, {
      parts: () => ({ id: 1, card: card as unknown as HTMLElement }),
      commit: (to) => did.push(to),
      details: () => did.push("details"),
      dragging() {},
      locked: () => locked(step),
    });
    const at = () => ({
      button: 0,
      clientX: (x * step) / 10,
      clientY: (y * step) / 10,
      isPrimary: true,
      pointerId: 1,
    });
    fire(stage, "pointerdown", at());
    for (step = 1; step <= 10; step++) fire(window, "pointermove", at());
    step = 10;
    fire(window, "pointerup", at());
    // The click that ends a drag never reaches the card, where it would be a tap.
    expect(fire(stage, "click").cancelBubble).toBe(true);
    return did;
  }
  const ways = [
    [-200, 0, "left"],
    [200, 0, "right"],
    [0, 200, "down"],
    [0, -200, "details"],
  ] as const;

  it("judges by where it ends, and opens the details for a pull up", () => {
    for (const [x, y, to] of ways) expect(dragged(x, y, () => false)).toEqual([to]);
  });

  it("does nothing if locked when it began, as it moved or as it let go", () => {
    for (const [x, y] of ways) {
      expect(dragged(x, y, () => true)).toEqual([]);
      expect(dragged(x, y, (step) => step >= 5)).toEqual([]);
      expect(dragged(x, y, (step) => step < 5)).toEqual([]);
    }
  });
});

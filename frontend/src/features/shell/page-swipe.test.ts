import { describe, expect, it, vi } from "vitest";

// What the motion settings read as the module loads.
vi.stubGlobal("matchMedia", () => ({ matches: false }));
vi.stubGlobal("document", { documentElement: { dataset: {} } });
const { speedometer } = await import("../../lib/gestures/drag");
const { band, bandSpeed, landing, rested, RETURN, springAt, strip, TURN, paced, unband } =
  await import("../../lib/gestures/strip");

const WIDTH = 390;

describe("the spring", () => {
  it("sets off from where the finger left it, at its speed", () => {
    const from = { x: -120, v: -900 };
    const off = springAt(from, -406, TURN, 0);
    expect(off.x).toBeCloseTo(from.x);
    expect(off.v).toBeCloseTo(from.v);
    const soon = springAt(from, -406, TURN, 0.0001);
    expect((soon.x - from.x) / 0.0001).toBeCloseTo(soon.v, -2);
  });

  it("passes its target a little, then rests there", () => {
    for (const [spring, least, most] of [
      [TURN, 0.005, 0.04],
      [RETURN, 0.03, 0.06],
    ] as const) {
      const xs = Array.from(
        { length: 200 },
        (_, i) => springAt({ x: 100, v: 0 }, 0, spring, i / 100).x,
      );
      expect(-Math.min(...xs)).toBeGreaterThan(100 * least);
      expect(-Math.min(...xs)).toBeLessThan(100 * most);
      expect(rested(springAt({ x: 400, v: 0 }, 0, spring, 0.7), 0)).toBe(true);
    }
  });

  it("goes on the same from any point it is caught at", () => {
    const from = { x: -200, v: -1500 },
      caught = springAt(from, -406, TURN, 0.08),
      on = springAt(caught, -406, TURN, 0.1),
      whole = springAt(from, -406, TURN, 0.18);
    expect(on.x).toBeCloseTo(whole.x, 6);
    expect(on.v).toBeCloseTo(whole.v, 6);
  });

  it("takes half the time when Animations is Fast", () => {
    const x = (s: typeof TURN, t: number) => springAt({ x: 100, v: 0 }, 0, s, t).x;
    expect(x(paced(TURN, 0.5), 0.1)).toBeCloseTo(x(TURN, 0.2), 6);
  });
});

describe("the ends", () => {
  it("give way ever less, as UIScrollView's do", () => {
    expect(band(100, WIDTH)).toBeCloseTo((55 * WIDTH) / (WIDTH + 55));
    expect(band(-100, WIDTH)).toBe(-band(100, WIDTH));
    expect(band(1e6, WIDTH)).toBeLessThan(WIDTH);
  });

  it("hold a page caught there where it is", () => {
    expect(unband(band(-140, WIDTH), WIDTH)).toBeCloseTo(-140);
  });

  it("pass on as much of the finger's speed as the page has", () => {
    const slope = (band(100.01, WIDTH) - band(100, WIDTH)) / 0.01;
    expect(bandSpeed(100, WIDTH)).toBeCloseTo(slope, 3);
  });
});

describe("the finger's speed", () => {
  it("counts its last moments", () => {
    const speed = speedometer();
    for (let t = 0; t <= 200; t += 10) speed.add(t, t < 110 ? 0 : t - 110);
    expect(speed.at(200)).toBeCloseTo(1000);
  });

  it("is nothing after a pause", () => {
    const speed = speedometer();
    for (let t = 0; t <= 50; t += 10) speed.add(t, t * 3);
    expect(speed.at(150)).toBe(0);
  });
});

describe("a release", () => {
  it("turns past a third of the way or on a flick, one page at a time", () => {
    expect(landing(0.4, 0, -160, 0)).toBe(1);
    expect(landing(0.3, 0, -120, 0)).toBe(0);
    expect(landing(0.1, 0, -40, -900)).toBe(1);
    expect(landing(-0.1, 0, 40, 900)).toBe(-1);
    expect(landing(0.02, 0, -8, -900)).toBe(0);
  });

  it("flicked back stays", () => {
    expect(landing(0.5, 0, -200, 900)).toBe(0);
  });

  it("after a catch goes on from the page it was heading to, or back", () => {
    // Caught most of the way to page 1, then flicked on, flicked back and let go.
    expect(landing(0.9, 1, -120, -900)).toBe(2);
    expect(landing(0.5, 1, 120, 900)).toBe(0);
    expect(landing(0.6, 1, 0, 0)).toBe(1);
  });
});

describe("the strip", () => {
  it("is caught mid-slide where it is and follows the finger from there", () => {
    let frame: ((t: number) => void) | undefined;
    vi.stubGlobal("requestAnimationFrame", (run: typeof frame) => ((frame = run), 1));
    vi.stubGlobal("cancelAnimationFrame", () => (frame = undefined));
    const place = vi.fn(),
      rest = vi.fn();
    const s = strip({ place, rest });
    s.set(WIDTH, 0, 2);
    s.grab();
    s.drag(-200);
    s.release(-200, -1000);
    frame!(performance.now());
    frame!(performance.now() + 60);
    expect(s.moving).toBe(true);
    const { x, v } = s.now;
    expect(x).toBeLessThan(-200);
    expect(v).toBeLessThan(0);
    s.grab();
    expect(s.moving).toBe(false);
    s.drag(0);
    expect(s.now.x).toBeCloseTo(x);
    s.drag(50);
    expect(s.now.x).toBeCloseTo(x + 50);
    s.release(50, 1200);
    frame!(performance.now());
    frame!(performance.now() + 5000);
    expect(rest).toHaveBeenCalledExactlyOnceWith(0);
    expect(place).toHaveBeenLastCalledWith(0);
  });
});

import { afterAll, describe, expect, it, vi } from "vitest";

// Read as the theme's motion loads, so the stub comes before the import.
vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
const { FAR, release } = await import("./deck-swipe");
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

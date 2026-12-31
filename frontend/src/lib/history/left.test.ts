import { afterAll, beforeEach, expect, test, vi } from "vitest";

let kept: string | null = null,
  full = false;
const leave: (() => void)[] = [];
vi.stubGlobal("performance", {
  getEntriesByType: () => [{ type: "reload" }],
  now: () => 0,
});
vi.stubGlobal("addEventListener", (_: string, on: () => void) => void leave.push(on));
vi.stubGlobal("document", { addEventListener() {}, hidden: false });
vi.stubGlobal("sessionStorage", {
  getItem: () => kept,
  setItem(_: string, value: string) {
    if (full) throw new Error("The quota has been exceeded.");
    kept = value;
  },
});
afterAll(() => void vi.unstubAllGlobals());

/** The page as it loads anew. */
const load = () => {
  vi.resetModules();
  leave.length = 0;
  return import("./left");
};

beforeEach(() => {
  kept = null;
  full = false;
});

test("a reload finds a place where the page left it, once", async () => {
  (await load()).onLeave("images", () => 40);
  for (const on of leave) on();
  const { leftAt } = await load();
  expect(leftAt("images")).toBe(40);
  expect(leftAt("images")).toBeUndefined();
});

test("a page loads whatever its storage holds, and leaves though it is full", async () => {
  for (const held of ["{", "null"]) {
    kept = held;
    expect((await load()).leftAt("images")).toBeUndefined();
  }
  full = true;
  (await load()).onLeave("images", () => 40);
  expect(() => leave.forEach((on) => on())).not.toThrow();
});

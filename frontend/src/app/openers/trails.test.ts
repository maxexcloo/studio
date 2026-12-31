import { afterAll, expect, test, vi } from "vitest";

const stored = new Map<string, string>();
let full = false;
vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
vi.stubGlobal("document", {
  documentElement: { toggleAttribute() {} },
  addEventListener() {},
  visibilityState: "visible",
});
vi.stubGlobal("addEventListener", () => {});
vi.stubGlobal("window", { addEventListener() {}, removeEventListener() {}, setTimeout: () => 0 });
vi.stubGlobal("location", { pathname: "/images" });
vi.stubGlobal("sessionStorage", {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem(key: string, value: string) {
    if (full) throw new DOMException("Full", "QuotaExceededError");
    stored.set(key, value);
  },
  removeItem: (key: string) => void stored.delete(key),
});
afterAll(() => void vi.unstubAllGlobals());

const { flush } = await import("solid-js");
const { fresh, show, trail } = await import("./trails");
const { resetAccountState } = await import("../../lib/saved/account-reset");

test("another account on this device doesn't open the session left on it", () => {
  const ref = fresh();
  show(ref);
  expect([...stored.values()]).toEqual([ref]);
  resetAccountState();
  expect([...stored.values()]).toEqual([]);
});

test("a session opens though storage is full", () => {
  full = true;
  const ref = fresh();
  show(ref);
  flush();
  expect(trail()).toBe(ref);
});

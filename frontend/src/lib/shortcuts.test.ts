import { expect, test, vi } from "vitest";

vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
vi.stubGlobal("document", { documentElement: { toggleAttribute() {} } });
vi.stubGlobal("navigator", { platform: "" });
const { keyName, matches } = await import("./shortcuts");

const key = (k: string, mods: Partial<KeyboardEvent> = {}) =>
  ({
    key: k,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    ...mods,
  }) as KeyboardEvent;

test("matches + zoom shortcut and checks Alt modifier", () => {
  expect(matches(key("+", { shiftKey: true }), "+ or =")).toBe(true);
  expect(matches(key("+"), "+ or =")).toBe(true);
  expect(matches(key("="), "+ or =")).toBe(true);
  expect(keyName("+")).toBe("+");
  expect(matches(key("ArrowLeft", { altKey: true }), "ArrowLeft")).toBe(false);
  expect(matches(key("ArrowLeft"), "ArrowLeft")).toBe(true);
  expect(matches(key("Enter", { altKey: true }), "Alt+Enter")).toBe(true);
  expect(matches(key("Enter"), "Alt+Enter")).toBe(false);
});

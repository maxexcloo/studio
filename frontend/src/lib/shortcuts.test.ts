import { expect, test, vi } from "vitest";

vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
vi.stubGlobal("document", { documentElement: { toggleAttribute() {} } });
vi.stubGlobal("navigator", { platform: "" });
const { keyName, layered, listedKeys, matches } = await import("./shortcuts");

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

test("Studio's keys list as registered and every other surface's A–Z", () => {
  const keys = ["Iterate", "Images", "Audio"].map((label, i) => ({ keys: String(i + 1), label }));
  expect(listedKeys("Studio", keys).map((k) => k.keys)).toEqual(["1", "2", "3"]);
  expect(listedKeys("Viewer", keys).map((k) => k.keys)).toEqual(["3", "2", "1"]);
});

test("A page's keys go behind a screen's, whichever mounts first", () => {
  const studio = { name: "Studio", list: [] },
    page = { name: "Gallery", list: [], page: true },
    deck = { name: "Deck", list: [], page: true },
    screen = { name: "Compare", list: [] },
    over = { name: "Viewer", list: [] };
  const names = (scopes: { name: string; list: never[]; page?: boolean }[]) =>
    scopes.reduce(layered, [] as ReturnType<typeof layered>).map((s) => s.name);
  expect(names([studio, page, screen])).toEqual(["Studio", "Gallery", "Compare"]);
  expect(names([studio, screen, page])).toEqual(["Studio", "Gallery", "Compare"]);
  expect(names([studio, screen, over, page, deck])).toEqual([
    "Studio",
    "Gallery",
    "Deck",
    "Compare",
    "Viewer",
  ]);
});

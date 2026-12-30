import { flush } from "solid-js";
import { afterAll, beforeEach, expect, test, vi } from "vitest";

import type { Kind } from "./draft";

const stored = new Map<string, string>();
type Listener = (e: object) => void;
/** Every tab's listeners, for its window and its document alike. */
let tabs: Map<string, Listener[]>[] = [];
let opening = new Map<string, Listener[]>();
const listen = (name: string, on: Listener) =>
  void opening.set(name, [...(opening.get(name) ?? []), on]);

vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
const page = {
  documentElement: { toggleAttribute() {} },
  addEventListener: listen,
  visibilityState: "visible",
  hidden: false,
  hasFocus: () => true,
  activeElement: null as object | null,
};
vi.stubGlobal("document", page);
vi.stubGlobal("addEventListener", listen);
vi.stubGlobal("window", {
  addEventListener: listen,
  removeEventListener() {},
  setTimeout: () => 0,
});
const storage = {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => {
    stored.set(key, value);
    // Every tab but the one saving hears of it.
    for (const tab of tabs)
      if (tab !== saving)
        tab
          .get("storage")
          ?.forEach((on) => on({ key, newValue: value, storageArea: localStorage }));
  },
  removeItem: (key: string) => void stored.delete(key),
};
vi.stubGlobal("localStorage", storage);
let now = 1000;
const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
let saving: Map<string, Listener[]> | undefined;

/** A tab: its own copy of the composer over the shared storage. */
async function openTab() {
  opening = new Map();
  vi.resetModules();
  const own = await import("./draft");
  const solid = await import("solid-js");
  const listeners = opening;
  tabs.push(listeners);
  return {
    write(kind: Kind, prompt: string) {
      own.switchKind(kind);
      solid.flush();
      own.updateDraft({ prompt });
      solid.flush();
    },
    prompt: (kind: Kind) => {
      solid.flush();
      return own.composer[kind].prompt;
    },
    /** Saves as the pause after typing does, leaving the tab open. */
    save() {
      saving = listeners;
      page.hidden = true;
      listeners.get("visibilitychange")?.forEach((on) => on({}));
      page.hidden = false;
      saving = undefined;
    },
    leaveBox() {
      page.activeElement = null;
      listeners.get("focusout")?.forEach((on) => on({}));
    },
    close() {
      saving = listeners;
      listeners.get("pagehide")?.forEach((on) => on({}));
      saving = undefined;
      tabs = tabs.filter((t) => t !== listeners);
    },
  };
}

beforeEach(() => {
  stored.clear();
  tabs = [];
  page.activeElement = null;
  page.hasFocus = () => true;
  now = 1000;
});
afterAll(() => {
  clock.mockRestore();
  vi.resetModules();
  flush();
});

for (const kind of ["image", "video", "audio"] as const)
  test(`a prompt written for ${kind} outlives an older tab, whichever closes first`, async () => {
    for (const olderFirst of [true, false]) {
      const older = await openTab(),
        newer = await openTab();
      newer.write(kind, `written ${olderFirst}`);
      for (const tab of olderFirst ? [older, newer] : [newer, older]) tab.close();
      expect((await openTab()).prompt(kind)).toBe(`written ${olderFirst}`);
      tabs = [];
    }
  });

test("tabs writing for different outputs keep both, and an idle one follows", async () => {
  const a = await openTab(),
    b = await openTab(),
    idle = await openTab();
  a.write("image", "a harbour");
  b.write("video", "a slow pan");
  a.close();
  // Saved elsewhere, the image prompt shows here while the video prompt stays unsaved.
  expect(b.prompt("image")).toBe("a harbour");
  expect(b.prompt("video")).toBe("a slow pan");
  b.close();
  expect(idle.prompt("image")).toBe("a harbour");
  expect(idle.prompt("video")).toBe("a slow pan");
});

/** A text box in use, with the text from `from` to `to` selected. */
const box = (value: string, from = 0, to = value.length) => ({
  value,
  selectionStart: from,
  selectionEnd: to,
});

for (const [state, at] of [
  ["empty", box("")],
  ["wholly selected", box("a jetty")],
] as const)
  test(`another tab's prompt waits while the box in use is ${state}`, async () => {
    const older = await openTab(),
      newer = await openTab();
    page.activeElement = at;
    older.write("image", "a harbour");
    older.close();
    expect(newer.prompt("image")).toBe("");
    newer.leaveBox();
    await Promise.resolve();
    expect(newer.prompt("image")).toBe("a harbour");
  });

test("a prompt typed while another tab's waits is kept once the box is left", async () => {
  const older = await openTab(),
    newer = await openTab();
  page.activeElement = box("");
  older.write("image", "a harbour");
  older.close();
  newer.write("image", "a jetty");
  newer.leaveBox();
  await Promise.resolve();
  expect(newer.prompt("image")).toBe("a jetty");
  newer.close();
  expect((await openTab()).prompt("image")).toBe("a jetty");
});

test("another tab's prompt shows at once with the caret in text, or in a window not in use", async () => {
  const older = await openTab(),
    newer = await openTab();
  page.activeElement = box("a jetty", 7);
  older.write("image", "a harbour");
  older.close();
  expect(newer.prompt("image")).toBe("a harbour");
  const third = await openTab();
  page.activeElement = box("");
  page.hasFocus = () => false;
  third.write("image", "a lighthouse");
  third.close();
  expect(newer.prompt("image")).toBe("a lighthouse");
});

test("the prompt written last stands, whichever tab saves last", async () => {
  const older = await openTab(),
    newer = await openTab();
  older.write("image", "a harbour");
  now += 300;
  newer.write("image", "a jetty");
  newer.close();
  // Its own save, still to come, was for text written earlier.
  expect(older.prompt("image")).toBe("a jetty");
  older.save();
  expect((await openTab()).prompt("image")).toBe("a jetty");
  now += 300;
  older.write("image", "a lighthouse");
  older.close();
  expect((await openTab()).prompt("image")).toBe("a lighthouse");
});

test("a late save leaves a later prompt it hasn't heard of", async () => {
  const older = await openTab(),
    newer = await openTab();
  older.write("image", "a harbour");
  now += 300;
  newer.write("image", "a jetty");
  // The older tab closes before word of the save reaches it.
  const open = tabs;
  tabs = [];
  newer.save();
  tabs = open;
  older.close();
  expect((await openTab()).prompt("image")).toBe("a jetty");
});

test("a prompt written after the clock is put back is saved", async () => {
  const older = await openTab(),
    newer = await openTab();
  older.write("image", "a harbour");
  older.close();
  now -= 500;
  newer.write("image", "a jetty");
  newer.close();
  expect((await openTab()).prompt("image")).toBe("a jetty");
});

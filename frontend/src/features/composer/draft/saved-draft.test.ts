import { flush } from "solid-js";
import { afterAll, beforeEach, expect, test, vi } from "vitest";

import type { Kind } from "./draft";

const stored = new Map<string, string>();
type Listener = (e: object) => void;
/** Every tab's listeners, for its window and its document alike. */
let tabs: Map<string, Listener[]>[] = [];
/** What the tabs' timers set without a delay have yet to run. */
let soon: (() => void)[] = [];
let opening = new Map<string, Listener[]>();
const listen = (name: string, on: Listener) =>
  void opening.set(name, [...(opening.get(name) ?? []), on]);

vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
vi.stubGlobal("document", {
  documentElement: { toggleAttribute() {} },
  addEventListener: listen,
  visibilityState: "visible",
});
vi.stubGlobal("addEventListener", listen);
vi.stubGlobal("window", {
  addEventListener: listen,
  removeEventListener() {},
  setTimeout: (run: () => void, delay = 0) => (delay ? 0 : soon.push(run)),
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
    close() {
      saving = listeners;
      listeners.get("pagehide")?.forEach((on) => on({}));
      saving = undefined;
      tabs = tabs.filter((t) => t !== listeners);
    },
  };
}

/** Lets the page's work after a change run, but no pause pass. */
const settle = () => soon.splice(0).forEach((run) => run());

beforeEach(() => {
  soon = [];
  stored.clear();
  tabs = [];
});
afterAll(() => {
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

test("a prompt is saved as it's written, so another tab's after it stands", async () => {
  const older = await openTab(),
    newer = await openTab();
  older.write("image", "a harbour");
  settle();
  expect(newer.prompt("image")).toBe("a harbour");
  newer.write("image", "a jetty");
  newer.close();
  settle();
  expect((await openTab()).prompt("image")).toBe("a jetty");
});

test("a prompt stays while storage refuses it, and is saved once it takes it", async () => {
  const tab = await openTab();
  const refuse = vi.spyOn(storage, "setItem").mockImplementation(() => {
    throw new Error("The quota has been exceeded.");
  });
  tab.write("image", "a harbour");
  expect(settle).not.toThrow();
  expect(() => tab.close()).not.toThrow();
  expect(tab.prompt("image")).toBe("a harbour");
  refuse.mockRestore();
  tab.write("image", "a harbour at dusk");
  settle();
  expect((await openTab()).prompt("image")).toBe("a harbour at dusk");
});

test("a malformed saved draft opens as a fresh one", async () => {
  stored.set("studio::draft", "{");
  expect((await openTab()).prompt("image")).toBe("");
});

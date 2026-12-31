import { beforeEach, expect, test, vi } from "vitest";

import type { Kind } from "./draft";

const stored = new Map<string, string>();
type Listener = (e: object) => void;
/** Every tab's listeners, for its window and its document alike. */
let tabs: Map<string, Listener[]>[] = [];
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
    /** Types a prompt, as `write` puts one there. */
    type(kind: Kind, prompt: string) {
      own.noteTyped(kind);
      this.write(kind, prompt);
    },
    sent: (kind: Kind) => own.noteSent(kind),
    open(kind: Kind) {
      own.switchKind(kind);
      solid.flush();
    },
    follow(kind: Kind) {
      own.followKind(kind);
      solid.flush();
    },
    either: () => own.eitherKind(),
    opened: () => own.composer.kind,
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

beforeEach(() => {
  stored.clear();
  tabs = [];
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
  // The image prompt saved elsewhere shows here beside this tab's video prompt.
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
  expect(newer.prompt("image")).toBe("a harbour");
  newer.write("image", "a jetty");
  newer.close();
  expect((await openTab()).prompt("image")).toBe("a jetty");
});

test("a tab typed in keeps its prompt until it is sent, and one that wasn't follows", async () => {
  const mine = await openTab(),
    other = await openTab(),
    idle = await openTab();
  mine.type("image", "first tab");
  other.type("image", "second tab");
  expect(mine.prompt("image")).toBe("first tab");
  expect(other.prompt("image")).toBe("second tab");
  expect(idle.prompt("image")).toBe("second tab");
  // Closing them saves nothing over the newest.
  mine.close();
  expect((await openTab()).prompt("image")).toBe("second tab");
  other.sent("image");
  idle.type("image", "third tab");
  expect(other.prompt("image")).toBe("third tab");
});

test("a prompt emptied in one tab stays in the tab it was typed in, and saved", async () => {
  const mine = await openTab(),
    other = await openTab();
  mine.type("image", "first tab");
  other.type("image", "second tab");
  mine.type("image", "");
  expect(mine.prompt("image")).toBe("");
  expect(other.prompt("image")).toBe("second tab");
  expect((await openTab()).prompt("image")).toBe("second tab");
  // With nothing of its own, it follows again.
  other.type("image", "second tab, longer");
  expect(mine.prompt("image")).toBe("second tab, longer");
});

test("a prompt emptied is saved so where no other tab wrote one", async () => {
  const mine = await openTab();
  mine.type("image", "a harbour");
  mine.type("image", "");
  expect((await openTab()).prompt("image")).toBe("");
});

test("the output opened is saved at once, so a new tab opens on it", async () => {
  const one = await openTab();
  one.open("video");
  expect((await openTab()).opened()).toBe("video");
});

test("Videos listing both makes video unless audio was chosen in the composer", async () => {
  const tab = await openTab();
  tab.follow("audio");
  expect(tab.opened()).toBe("audio");
  expect(tab.either()).toBe("video");
  expect((await openTab()).either()).toBe("video");
  // Chosen there while the page already lists audio.
  tab.open("audio");
  tab.follow("audio");
  expect(tab.either()).toBe("audio");
  expect((await openTab()).either()).toBe("audio");
  tab.follow("video");
  expect(tab.either()).toBe("video");
});

test("a prompt stays while storage refuses it, and is saved once it takes it", async () => {
  const tab = await openTab();
  const refuse = vi.spyOn(storage, "setItem").mockImplementation(() => {
    throw new Error("The quota has been exceeded.");
  });
  expect(() => tab.write("image", "a harbour")).not.toThrow();
  expect(() => tab.close()).not.toThrow();
  expect(tab.prompt("image")).toBe("a harbour");
  refuse.mockRestore();
  tab.write("image", "a harbour at dusk");
  expect((await openTab()).prompt("image")).toBe("a harbour at dusk");
});

test("a malformed saved draft opens as a fresh one", async () => {
  stored.set("studio::draft", "{");
  expect((await openTab()).prompt("image")).toBe("");
});

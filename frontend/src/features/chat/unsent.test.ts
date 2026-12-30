import { action, flush } from "solid-js";
import { beforeEach, expect, test, vi } from "vitest";

const storage = new Map<string, string>();
const listeners: ((e: object) => void)[] = [];
vi.stubGlobal("localStorage", {
  getItem: (key: string) => storage.get(key) ?? null,
  removeItem: (key: string) => storage.delete(key),
  setItem: (key: string, value: string) => storage.set(key, value),
});
vi.stubGlobal("window", {
  addEventListener: (type: string, on: (e: object) => void) =>
    type === "storage" && listeners.push(on),
  removeEventListener() {},
});

const request = vi.fn(async (..._: unknown[]) => ({}));
vi.mock("../../api/client", async (original) => ({
  ...(await original<object>()),
  api: { request: (...args: unknown[]) => request(...args) },
}));

const { accountKey } = await import("../../lib/account");
const { isUnsaved, keepUnsent, noteUnsent, saveUnsent, unsentText } = await import("./unsent");
const stored = () => JSON.parse(storage.get(accountKey("chat"))!);
const sentTexts = () =>
  request.mock.calls.map(([, { body }]: any) => body.unsent ?? body.chatDraft);

beforeEach(() => request.mockClear());

test("text kept as a mutation opens is saved, and stays as another chat's is kept", async () => {
  const answered = Promise.withResolvers<void>();
  const leave = action(async function* () {
    keepUnsent("a", "In the chat");
    yield answered.promise;
  });
  const done = leave();
  flush();
  await saveUnsent("a");
  expect(sentTexts()).toEqual(["In the chat"]);
  keepUnsent("new", "In New Chat");
  expect(stored().drafts).toEqual({ a: "In the chat", new: "In New Chat" });
  expect(unsentText("a")).toBe("In the chat");
  answered.resolve();
  await done;
  await saveUnsent("new");
  expect(stored().unsaved).toEqual({});
});

test("another tab's save doesn't replace what is typed here", async () => {
  noteUnsent("b", "Here");
  const newValue = JSON.stringify({ drafts: { b: "There" }, unsaved: {} });
  for (const hear of listeners)
    hear({ key: accountKey("chat"), storageArea: localStorage, newValue });
  expect(unsentText("b")).toBe("Here");
  await saveUnsent("b");
  expect(sentTexts()).toEqual(["Here"]);
  expect(isUnsaved("b")).toBe(false);
  expect(stored().drafts.b).toBe("Here");
});

test("more typed while a save is under way keeps its mark", async () => {
  keepUnsent("c", "One");
  request.mockImplementationOnce(async () => {
    noteUnsent("c", "One and two");
    return {};
  });
  await saveUnsent("c");
  expect([isUnsaved("c"), unsentText("c")]).toEqual([true, "One and two"]);
});

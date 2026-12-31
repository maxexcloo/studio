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

const request = vi.fn(async (_url: string, _init: RequestInit) => Response.json({}));
vi.stubGlobal("fetch", request);

const { accountKey } = await import("../../../lib/saved/account");
const { fromAccount, isUnsaved, keepUnsent, noteUnsent, saveUnsent, unsentText } =
  await import("./unsent");
const stored = () => JSON.parse(storage.get(accountKey("chat"))!);
const sentTexts = () =>
  request.mock.calls.map(([, init]) => {
    const body = JSON.parse(init.body as string);
    return body.unsent ?? body.chatDraft;
  });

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

/** Another tab of this browser saves its copy, as this one hears of it. */
const otherTab = (drafts: Record<string, string>, unsaved: Record<string, true> = {}) => {
  const newValue = JSON.stringify({ drafts, unsaved });
  storage.set(accountKey("chat"), newValue);
  for (const hear of listeners)
    hear({ key: accountKey("chat"), storageArea: localStorage, newValue });
};

test("another tab's save doesn't replace what is being typed here", async () => {
  noteUnsent("b", "Here");
  otherTab({ b: "There" });
  expect(unsentText("b")).toBe("Here");
  keepUnsent("b", "Here");
  await saveUnsent("b");
  expect(sentTexts()).toEqual(["Here"]);
  expect(isUnsaved("b")).toBe(false);
  expect(stored().drafts.b).toBe("Here");
});

test("more typed while a save is under way keeps its mark", async () => {
  keepUnsent("c", "One");
  request.mockImplementationOnce(async () => {
    noteUnsent("c", "One and two");
    return Response.json({});
  });
  await saveUnsent("c");
  expect([isUnsaved("c"), unsentText("c")]).toEqual([true, "One and two"]);
});

test("text another tab sent isn't saved again", async () => {
  request.mockResolvedValueOnce(Response.json({ error: "Studio is busy" }, { status: 500 }));
  keepUnsent("d", "Sent by the other tab");
  await saveUnsent("d");
  expect(isUnsaved("d")).toBe(true);
  otherTab({ d: "" }, { d: true });
  expect(unsentText("d")).toBe("");
  otherTab({ d: "" });
  expect(isUnsaved("d")).toBe(false);
  request.mockClear();
  await saveUnsent("d");
  expect(request).not.toHaveBeenCalled();
});

test("a save leaves the text another tab stored meanwhile, and its mark", async () => {
  keepUnsent("e", "Older");
  request.mockImplementationOnce(async () => {
    otherTab({ e: "Newer, from the other tab" }, { e: true });
    return Response.json({});
  });
  await saveUnsent("e");
  expect(stored()).toMatchObject({
    drafts: { e: "Newer, from the other tab" },
    unsaved: { e: true },
  });
  expect(unsentText("e")).toBe("Newer, from the other tab");
});

test("the account's copy takes this browser's place, but not that of text it has yet to take", async () => {
  keepUnsent("f", "Sent from another device");
  await saveUnsent("f");
  expect(fromAccount("f", "")).toBe("");
  expect(unsentText("f")).toBe("");
  noteUnsent("f", "Newer");
  expect(fromAccount("f", "")).toBe("Newer");
  expect(unsentText("f")).toBe("Newer");
});

test("a clear names the text it clears, as another device may have saved more since", async () => {
  keepUnsent("g", "Sent from here");
  await saveUnsent("g");
  keepUnsent("g", "");
  await saveUnsent("g");
  expect(request.mock.calls.map(([, init]) => JSON.parse(init.body as string))).toEqual([
    { unsent: "Sent from here" },
    { unsent: "", was: "Sent from here" },
  ]);
});

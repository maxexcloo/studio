import { createRoot, createSignal, flush } from "solid-js";
import { expect, test, vi } from "vitest";

vi.hoisted(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    removeItem: (key: string) => storage.delete(key),
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  vi.stubGlobal("window", { addEventListener() {}, removeEventListener() {}, setTimeout });
});
vi.stubGlobal(
  "fetch",
  vi.fn(async () => Response.json({})),
);
vi.mock("../../../queries/account/events", () => ({ connection: () => "live" }));

const { saveUnsentNow, useTyping } = await import("./typing");
const { isUnsaved, noteReturned, saveUnsent } = await import("./unsent");

/** A message box open on a chat whose text was typed here and saved, as the account's copy changes. */
async function typedAndSaved(id: string) {
  const [account, setAccount] = createSignal<string | undefined>("");
  const box = createRoot(() =>
    useTyping(
      () => id,
      account,
      () => undefined,
    ),
  );
  flush();
  box.type("Typed here");
  box.flush();
  await saveUnsent(id);
  expect(isUnsaved(id)).toBe(false);
  return (text: string) => {
    setAccount(text);
    flush();
    return box.text();
  };
}

test("words typed and saved in New Chat stay as other devices clear and write its draft", async () => {
  const hear = await typedAndSaved("new");
  expect(["Typed here", "", "Another device's"].map(hear)).toEqual(Array(3).fill("Typed here"));
});

test("a chat's saved words go once they are sent or cleared elsewhere", async () => {
  const hear = await typedAndSaved("a");
  expect(["Typed here", "Another device's", ""].map(hear)).toEqual([
    "Typed here",
    "Typed here",
    "",
  ]);
});

/** A message box moved to New Chat from the chat Studio refused to make, as the account's copy changes. */
function refused() {
  const [id, setId] = createSignal("refused");
  const [account, setAccount] = createSignal<string | undefined>("");
  const box = createRoot(() => useTyping(id, account, () => undefined));
  flush();
  return {
    open: (chat: string) => {
      setId(chat);
      flush();
      return box.text();
    },
    hear: (text: string) => {
      setAccount(text);
      flush();
      return box.text();
    },
  };
}

test("words put back in New Chat stay as other devices write its draft, until it is left", async () => {
  const box = refused();
  noteReturned("new", "Not sent");
  saveUnsentNow("new", "Not sent");
  expect(box.open("new")).toBe("Not sent");
  await saveUnsent("new");
  expect(["Not sent", "", "Another device's"].map(box.hear)).toEqual(Array(3).fill("Not sent"));
  // Nothing has been typed or put back since it was left, so the account's draft shows.
  box.open("b");
  expect(box.open("new")).toBe("Another device's");
  expect(box.hear("Newer still")).toBe("Newer still");
});

test("words put back but since replaced on the account don't hold the box", async () => {
  const box = refused();
  noteReturned("new", "Not sent");
  saveUnsentNow("new", "Not sent");
  await saveUnsent("new");
  box.hear("Another device's");
  expect(box.open("new")).toBe("Another device's");
  expect(box.hear("Newer still")).toBe("Newer still");
});

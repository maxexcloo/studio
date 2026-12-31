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

const { useTyping } = await import("./typing");
const { isUnsaved, saveUnsent } = await import("./unsent");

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

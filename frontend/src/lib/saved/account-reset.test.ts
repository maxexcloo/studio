import { expect, test, vi } from "vitest";

const saved = new Map<string, string>();
const reload = vi.fn();
vi.stubGlobal(
  "localStorage",
  new Proxy(
    {
      getItem: (k: string) => saved.get(k) ?? null,
      setItem: (k: string, v: string) => void saved.set(k, v),
      removeItem: (k: string) => void saved.delete(k),
    },
    {
      ownKeys: () => [...saved.keys()],
      getOwnPropertyDescriptor: () => ({ configurable: true, enumerable: true }),
    },
  ),
);
const kept = new Map<string, string>();
vi.stubGlobal("sessionStorage", {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => void kept.set(k, v),
  removeItem: (k: string) => void kept.delete(k),
});
vi.stubGlobal("location", { reload });
const failed = vi.fn();
vi.stubGlobal("reportError", failed);

const { onAccountReset } = await import("./account-reset");
const { accountKey, adopt } = await import("./account");

test("another account empties what the last one left, then reloads; the device's first keeps it", () => {
  const held = new Map([[1, "theirs"]]);
  onAccountReset(() => {
    throw new Error("one that fails");
  });
  onAccountReset(() => held.clear());

  adopt(1);
  expect(held.size).toBe(1);
  expect(accountKey("x")).toBe("studio:1:x");
  adopt(1);
  expect(held.size).toBe(1);
  expect(reload).not.toHaveBeenCalled();

  adopt(2);
  expect(held.size).toBe(0);
  expect(failed).toHaveBeenCalledOnce();
  expect(reload).toHaveBeenCalledOnce();
  // Each request under way may bring word of the other account.
  adopt(2);
  expect(reload).toHaveBeenCalledOnce();
  // This page still belongs to the first until it reloads, so nothing late is saved under the second.
  expect(accountKey("x")).toBe("studio:1:x");
});

test("a page Studio reloads knows an account was signed in, and one opened afresh doesn't", async () => {
  const opened = async () => {
    vi.resetModules();
    return import("./account");
  };
  const first = await opened();
  first.reload();
  expect((await opened()).wasSignedIn()).toBe(false);

  const second = await opened();
  second.adopt(1);
  second.reload();
  expect((await opened()).wasSignedIn()).toBe(true);
  expect((await opened()).wasSignedIn()).toBe(false);
});

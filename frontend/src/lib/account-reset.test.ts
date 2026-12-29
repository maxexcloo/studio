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
  // This page still belongs to the first until it reloads, so nothing late is saved under the second.
  expect(accountKey("x")).toBe("studio:1:x");
});

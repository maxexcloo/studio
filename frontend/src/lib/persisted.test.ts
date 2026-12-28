import { flush } from "solid-js";
import { expect, test, vi } from "vitest";

test("another tab's save changes the saved keys and leaves the unsaved ones be", async () => {
  let hear: (e: object) => void = () => {};
  vi.stubGlobal("localStorage", { getItem: () => null, setItem() {} });
  vi.stubGlobal("window", {
    addEventListener: (_: string, on: typeof hear) => (hear = on),
    removeEventListener() {},
  });
  const { accountKey } = await import("./account");
  const { persisted } = await import("./persisted");
  const [state, save] = persisted("gallery", { q: "", columns: [2] }, false, ["q"]);
  save({ q: "harbour" });
  hear({
    key: accountKey("gallery"),
    storageArea: localStorage,
    newValue: JSON.stringify({ columns: [3] }),
  });
  flush();
  expect({ ...state }).toEqual({ q: "harbour", columns: [3] });
});

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { StoreCollection } from "../../api/types.gen";
import { keys } from "../../data/cache/queries";

vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
vi.mock("../account/events", () => ({ onEvent: () => {} }));
Object.assign(globalThis, { window: globalThis });
const { queryClient } = await import("../client/client");
const { sent } = await import("../client/sent.fixture");
const collections = await import("./collections");

const names = () =>
  queryClient.getQueryData<StoreCollection[]>(keys.collections)!.map((c) => c.name);

beforeEach(() => {
  queryClient.setQueryData(keys.collections, [
    { id: "a", name: "Gums" },
    { id: "b", name: "Wattles" },
  ] as StoreCollection[]);
});
afterEach(() => {
  queryClient.clear();
  vi.unstubAllGlobals();
});

const refused = () => Response.json({ error: "Refused" }, { status: 409 });

test("renaming a collection changes it alone, and is put back when refused", async () => {
  const rename = { id: "b", name: "Banksias" };
  expect(await sent(collections.useRenameCollection, rename)).toEqual([
    ["PUT /api/gallery/collections/b", { name: "Banksias" }],
  ]);
  expect(names()).toEqual(["Gums", "Banksias"]);
  await expect(
    sent(collections.useRenameCollection, { id: "a", name: "Ironbarks" }, refused()),
  ).rejects.toThrow("Refused");
  expect(names()).toEqual(["Gums", "Banksias"]);
});

test("deleting a collection drops it alone, and is put back when refused", async () => {
  await expect(sent(collections.useDeleteCollection, "a", refused())).rejects.toThrow("Refused");
  expect(names()).toEqual(["Gums", "Wattles"]);
  expect(await sent(collections.useDeleteCollection, "a")).toEqual([
    ["DELETE /api/gallery/collections/a"],
  ]);
  expect(names()).toEqual(["Wattles"]);
});

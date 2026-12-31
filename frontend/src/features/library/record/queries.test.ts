import { afterEach, expect, test, vi } from "vitest";

vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
Object.assign(globalThis, { window: globalThis });
const { sent } = await import("../../../queries/client/sent.fixture");
const { useDeleteItem } = await import("./queries");

afterEach(() => vi.unstubAllGlobals());

test("deleting a record names the version shown, and a LoRA without one deletes its file", async () => {
  expect(await sent(useDeleteItem, { id: "ink/wash", kind: "loras", version: 3 })).toEqual([
    ["DELETE /api/library/items/loras/ink/wash?version=3"],
  ]);
  expect(await sent(useDeleteItem, { id: "ink/wash", kind: "loras", version: 0 })).toEqual([
    ["DELETE /api/library/files/loras/ink/wash.safetensors"],
  ]);
  expect(await sent(useDeleteItem, { id: "gums", kind: "guides", version: 0 })).toEqual([
    ["DELETE /api/library/items/guides/gums?version=0"],
  ]);
});

import { afterEach, expect, test, vi } from "vitest";

vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
Object.assign(globalThis, { window: globalThis });
const { queryClient } = await import("../../../queries/client/client");
const { read, sent } = await import("../../../queries/client/sent.fixture");
const { useDeleteItem, useRecordVersions } = await import("./queries");

afterEach(() => {
  queryClient.clear();
  vi.unstubAllGlobals();
});

test("deleting a record names the version shown, and a LoRA without one deletes its file", async () => {
  expect(await sent(useDeleteItem, { id: "ink/wash", kind: "loras", version: 3 }, {})).toEqual([
    ["DELETE /api/library/items/loras/ink/wash?version=3"],
  ]);
  expect(await sent(useDeleteItem, { id: "ink/wash", kind: "loras", version: 0 })).toEqual([
    ["DELETE /api/library/files/loras/ink/wash.safetensors"],
  ]);
  expect(await sent(useDeleteItem, { id: "gums", kind: "guides", version: 0 }, {})).toEqual([
    ["DELETE /api/library/items/guides/gums?version=0"],
  ]);
});

test("a record's versions are read by its kind and whole ID", async () => {
  const versions = [{ version: 2 }, { version: 1 }];
  const { data, requests } = await read(
    () =>
      useRecordVersions(
        () => "loras",
        () => "ink/wash",
      ),
    { versions },
  );
  expect(requests).toEqual([["GET /api/library/versions/loras/ink/wash"]]);
  expect(data).toEqual(versions);
});

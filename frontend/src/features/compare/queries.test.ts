import { afterEach, expect, test, vi } from "vitest";

vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
Object.assign(globalThis, { window: globalThis });
const { sent } = await import("../../queries/client/sent.fixture");
const compare = await import("./queries");

afterEach(() => vi.unstubAllGlobals());

const comparison = "/api/plugins/compare/comparisons/7";

test("a comparison is renamed, archived and restored by its own ID", async () => {
  expect(await sent(compare.useRenameComparison, { id: 7, title: "Gums" })).toEqual([
    [`PATCH ${comparison}`, { title: "Gums" }],
  ]);
  expect(await sent(compare.useArchiveComparison, { id: 7, restore: false })).toEqual([
    [`DELETE ${comparison}`],
  ]);
  expect(await sent(compare.useArchiveComparison, { id: 7, restore: true })).toEqual([
    [`POST ${comparison}/restore`],
  ]);
});

test("a comparison takes more sides, and a winner or none", async () => {
  const variants = [{ kind: "image", model: "gum" }];
  expect(await sent(compare.useAddVariants, { id: 7, variants })).toEqual([
    [`POST ${comparison}/variants`, { variants }],
  ]);
  expect(await sent(compare.usePickWinner, { id: 7, mediaId: 9 })).toEqual([
    [`PUT ${comparison}/winner`, { mediaId: 9 }],
  ]);
  expect(await sent(compare.usePickWinner, { id: 7 })).toEqual([
    [`PUT ${comparison}/winner`, { mediaId: null }],
  ]);
});

test("keeping a LoRA's strength leaves the rest of its record as it stands now", async () => {
  const record = {
    data: { strength: 1, triggers: ["ink"] },
    id: "ink",
    kind: "loras",
    name: "Ink",
    review: "reviewed",
    version: 3,
  };
  expect(await sent(compare.useSaveStrength, { name: "ink", strength: 0.6 }, record)).toEqual([
    ["GET /api/library/items/loras/ink"],
    ["PUT /api/library/items/loras/ink", { ...record, data: { strength: 0.6, triggers: ["ink"] } }],
  ]);
});

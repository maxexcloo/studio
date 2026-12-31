import { afterEach, expect, test, vi } from "vitest";

vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
Object.assign(globalThis, { window: globalThis });
const { sent } = await import("../../../queries/client/sent.fixture");
const { useDeleteRecipe } = await import("./queries");

afterEach(() => vi.unstubAllGlobals());

test("a recipe is deleted by its whole name", async () => {
  expect(await sent(useDeleteRecipe, "Ink & Wash")).toEqual([
    ["DELETE /api/library/recipes?name=Ink+%26+Wash"],
  ]);
});

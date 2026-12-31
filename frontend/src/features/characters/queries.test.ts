import { afterEach, expect, test, vi } from "vitest";

vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
Object.assign(globalThis, { window: globalThis });
const { answering, sent } = await import("../../queries/client/sent.fixture");
const characters = await import("./queries");

afterEach(() => vi.unstubAllGlobals());

test("a character is made, saved over itself and deleted by its own ID", async () => {
  const input = { name: "Ana" } as Parameters<typeof characters.saveCharacter>[0]["input"];
  const requests = answering();
  await characters.saveCharacter({ input });
  await characters.saveCharacter({ id: 7, input });
  expect(requests).toEqual([
    ["POST /api/characters", input],
    ["PUT /api/characters/7", input],
  ]);
  expect(await sent(characters.useDeleteCharacter, 7)).toEqual([["DELETE /api/characters/7"]]);
});

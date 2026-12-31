import { afterEach, expect, test, vi } from "vitest";

vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
Object.assign(globalThis, { window: globalThis });
const { sent } = await import("../../../queries/client/sent.fixture");
const fleet = await import("./fleet-queries");

afterEach(() => vi.unstubAllGlobals());

test("a fleet entry and the file's text are changed at the version they were read at", async () => {
  const entry = { model: "/models/gum.rad", name: "gum", version: "v1" };
  expect(await sent(fleet.useSaveFleetModel, entry as never)).toEqual([
    ["PUT /api/library/fleet/models/gum", entry],
  ]);
  expect(await sent(fleet.useRemoveFleetModel, { name: "gum", version: "v1" })).toEqual([
    ["DELETE /api/library/fleet/models/gum?version=v1"],
  ]);
  const file = { text: "models: {}", version: "v1" };
  expect(await sent(fleet.useSaveFleetConfig, file as never)).toEqual([
    ["PUT /api/library/fleet/config", file],
  ]);
});

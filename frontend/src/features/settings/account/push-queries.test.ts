import { afterEach, expect, test, vi } from "vitest";

vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
vi.mock("../../../pwa/push", () => ({}));
Object.assign(globalThis, { window: globalThis });
const { sent } = await import("../../../queries/client/sent.fixture");
const { useRemoveDevice } = await import("./push-queries");

afterEach(() => vi.unstubAllGlobals());

test("removing a device ends its notifications alone", async () => {
  expect(await sent(useRemoveDevice, "phone")).toEqual([
    ["DELETE /api/plugins/push/subscriptions/phone"],
  ]);
});

import { afterEach, expect, test, vi } from "vitest";

import { settingsKeys } from "../../../data/cache/settings";

vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
Object.assign(globalThis, { window: globalThis });
const { queryClient } = await import("../../../queries/client/client");
const { answering, read, sent } = await import("../../../queries/client/sent.fixture");
const { within } = await import("../../../queries/client/within.fixture");
const { createRoot } = await import("solid-js");
const studio = await import("./queries");

afterEach(() => {
  queryClient.clear();
  vi.unstubAllGlobals();
});

test("Normalise previews without a change, and once applied has every name read again", async () => {
  queryClient.setQueryData(["read"], 1);
  const stale = () => queryClient.getQueryState(["read"])!.isInvalidated;
  const found = { applied: false, mapped: [{}] };
  expect(await sent(studio.useNormalise, false, found)).toEqual([["GET /api/library/normalise"]]);
  expect(stale()).toBe(false);
  expect(await sent(studio.useNormalise, true, { ...found, applied: true })).toEqual([
    ["POST /api/library/normalise"],
  ]);
  expect(stale()).toBe(true);
});

test("Catch Up and the update's check and start show the status Studio answers with", async () => {
  expect(await sent(studio.useCatchUp, undefined, { left: 2 })).toEqual([
    ["POST /api/admin/gallery/descriptions"],
  ]);
  expect(queryClient.getQueryData(settingsKeys.descriptions)).toEqual({ left: 2 });
  expect(await sent(studio.useCheckUpdate, undefined, { state: "available" })).toEqual([
    ["POST /api/admin/update/check"],
  ]);
  expect(queryClient.getQueryData(settingsKeys.update)).toEqual({ state: "available" });
  expect(await sent(studio.useApplyUpdate, undefined, { state: "downloading" })).toEqual([
    ["POST /api/admin/update"],
  ]);
  expect(queryClient.getQueryData(settingsKeys.update)).toEqual({ state: "downloading" });
});

test("the update status is read only where Studio can update itself", async () => {
  const requests = answering();
  createRoot((dispose) => {
    within(() => studio.useUpdateStatus(() => false));
    dispose();
  });
  await new Promise((resolve) => setTimeout(resolve));
  expect(requests).toEqual([]);

  const status = { current: "1", state: "current" };
  const shown = await read(() => studio.useUpdateStatus(() => true), status);
  expect(shown.requests).toEqual([["GET /api/admin/update"]]);
  expect(shown.data).toEqual(status);
});

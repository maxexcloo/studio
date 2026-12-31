import { afterEach, expect, test, vi } from "vitest";

import { keys } from "../../../data/cache/queries";

Object.assign(globalThis, { window: globalThis });
const { queryClient } = await import("../../../queries/client/client");
const { sent } = await import("../../../queries/client/sent.fixture");
const account = await import("./queries");

afterEach(() => {
  queryClient.clear();
  vi.unstubAllGlobals();
});

test("signing out ends the one session named, or every other", async () => {
  expect(await sent(account.useSignOutSession, "a b")).toEqual([["DELETE /api/sessions/a%20b"]]);
  expect(await sent(account.useSignOutSession, undefined)).toEqual([["DELETE /api/sessions"]]);
});

test("resetting settings shows what Studio kept", async () => {
  queryClient.setQueryData(keys.preferences, { imageCount: 3, seenImages: 5 });
  expect(await sent(account.useResetPreferences, undefined, { seenImages: 5 })).toEqual([
    ["DELETE /api/preferences"],
  ]);
  expect(queryClient.getQueryData(keys.preferences)).toEqual({ seenImages: 5 });
});

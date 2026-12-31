import { afterEach, expect, test, vi } from "vitest";

import { keys } from "../../data/cache/queries";

Object.assign(globalThis, { window: globalThis });
const { queryClient } = await import("../../queries/client/client");
const { sent } = await import("../../queries/client/sent.fixture");
const { useRenameMe } = await import("./queries");

afterEach(() => {
  queryClient.clear();
  vi.unstubAllGlobals();
});

test("naming the account changes its name alone", async () => {
  queryClient.setQueryData(keys.me, { id: 1, name: "Studio", setup: true });
  expect(await sent(useRenameMe, "Ana", { id: 1, name: "Ana" })).toEqual([
    ["PATCH /api/me", { name: "Ana" }],
  ]);
  expect(queryClient.getQueryData(keys.me)).toEqual({ id: 1, name: "Ana", setup: true });
});

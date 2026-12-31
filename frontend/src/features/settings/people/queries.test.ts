import { afterEach, expect, test, vi } from "vitest";

import { settingsKeys } from "../../../data/cache/settings";

Object.assign(globalThis, { window: globalThis });
const { queryClient } = await import("../../../queries/client/client");
const { answering, sent } = await import("../../../queries/client/sent.fixture");
const { within } = await import("../../../queries/client/within.fixture");
const { createRoot, flush } = await import("solid-js");
const people = await import("./queries");

afterEach(() => {
  queryClient.clear();
  vi.unstubAllGlobals();
});

type Change = Parameters<ReturnType<typeof people.useAdminChange>["mutate"]>[0];

test.each<[Change, string, unknown?]>([
  [{ op: "create", account: { name: "Ana" } }, "POST /api/admin/accounts", { name: "Ana" }],
  [
    { op: "update", id: 7, account: { disabled: true } },
    "PATCH /api/admin/accounts/7",
    { disabled: true },
  ],
  [{ op: "delete", id: 7 }, "DELETE /api/admin/accounts/7"],
  [{ op: "gallery", id: 7 }, "DELETE /api/admin/accounts/7/gallery"],
  [{ op: "taste", id: 7 }, "POST /api/plugins/taste/accounts/7/reset"],
  [{ op: "deleteGroup", group: "family" }, "DELETE /api/admin/groups/family"],
  [{ op: "defaultGroup", group: "family" }, "PUT /api/admin/default-group", { groupId: "family" }],
])("%j asks for that alone", async (change, request, body) => {
  expect(await sent(people.useAdminChange, change)).toEqual([body ? [request, body] : [request]]);
});

test("a group is added, or saved over the one it was", async () => {
  const group = { id: "family", name: "Family" } as Extract<Change, { op: "group" }>["group"];
  expect(await sent(people.useAdminChange, { op: "group", group, isNew: true })).toEqual([
    ["POST /api/admin/groups", group],
  ]);
  expect(await sent(people.useAdminChange, { op: "group", group, isNew: false })).toEqual([
    ["PUT /api/admin/groups/family", group],
  ]);
});

test("one person's Defaults, Taste and Dream are read and saved as theirs", async () => {
  const requests = answering({ imageCount: 1 }, { likes: "gums" }, { paused: false });
  const { person, dispose } = createRoot((dispose) => ({
    person: within(() => people.useAccountPreferences(() => 7, { dream: true, taste: true })),
    dispose,
  }));
  flush();
  await vi.waitFor(() => expect(requests).toHaveLength(3));
  expect(requests.splice(0)).toEqual([
    ["GET /api/admin/accounts/7/work"],
    ["GET /api/plugins/taste/accounts/7/profile"],
    ["GET /api/plugins/dream/accounts/7/state"],
  ]);
  const cached = (name: string) => queryClient.getQueryData(settingsKeys.account(7, name));
  await vi.waitFor(() => expect(cached("dream")).toEqual({ paused: false }));

  const saved = answering(
    { imageCount: 4 },
    { likes: "wattles" },
    { paused: true },
    { paused: false },
  );
  await person.saveWork.mutate({ imageCount: 4 });
  await person.saveTaste.mutate({ likes: "wattles" } as never);
  await person.setDream.mutate(false);
  expect(cached("dream")).toEqual({ paused: true });
  await person.setDream.mutate(true);
  expect(saved).toEqual([
    ["PATCH /api/admin/accounts/7/work", { imageCount: 4 }],
    ["PATCH /api/plugins/taste/accounts/7/profile", { likes: "wattles" }],
    ["POST /api/plugins/dream/accounts/7/pause"],
    ["POST /api/plugins/dream/accounts/7/resume"],
  ]);
  expect([cached("work"), cached("taste"), cached("dream")]).toEqual([
    { imageCount: 4 },
    { likes: "wattles" },
    { paused: false },
  ]);
  dispose();
});

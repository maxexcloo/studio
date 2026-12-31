import { afterEach, expect, test, vi } from "vitest";

import { queries } from "../../../data/cache/queries";

Object.assign(globalThis, { window: globalThis });
const { queryClient } = await import("../../../queries/client/client");
const { answering } = await import("../../../queries/client/sent.fixture");
const { revokeShares, shareLink } = await import("./links");

afterEach(() => {
  queryClient.clear();
  vi.unstubAllGlobals();
});

const link = (id: string) => ({ createdAt: 1, id, url: `/share/${id}` });

test("a share link is made once and listed, and revoking ends every one of the item's", async () => {
  const listed = () => queryClient.getQueryData(queries.shares(7).queryKey);
  queryClient.setQueryData(queries.shares(7).queryKey, [link("a")]);
  const requests = answering(link("b"), link("b"));
  expect([await shareLink(7), await shareLink(7)]).toEqual(["/share/b", "/share/b"]);
  expect(listed()).toEqual([link("a"), link("b")]);
  await revokeShares(7);
  expect(requests).toEqual([
    ["POST /api/plugins/shares/media/7"],
    ["POST /api/plugins/shares/media/7"],
    ["DELETE /api/plugins/shares/media/7/a"],
    ["DELETE /api/plugins/shares/media/7/b"],
  ]);
  expect(listed()).toEqual([]);
});

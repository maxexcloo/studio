import { QueryClient } from "@tanstack/query-core";
import { expect, test } from "vitest";

import { keys } from "../../data/cache/queries.ts";
import { shareKeys } from "../../data/plugin-cache/shares.ts";
import shares from "./events.ts";

test("revoking every link empties each list of links held, and nothing else", () => {
  const client = new QueryClient();
  const link = [{ id: "a" }];
  for (const key of [keys.shares(1), keys.shares(2), shareKeys.chats, shareKeys.links])
    client.setQueryData(key, link);
  client.setQueryData(keys.versions(1), link);
  shares.events["shares.revoked.all"]({}, client);
  for (const key of [keys.shares(1), keys.shares(2), shareKeys.chats, shareKeys.links]) {
    expect(client.getQueryData(key)).toEqual([]);
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  }
  expect(client.getQueryData(keys.versions(1))).toEqual(link);
  expect(client.getQueryState(keys.versions(1))?.isInvalidated).toBe(false);
});

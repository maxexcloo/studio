import { QueryClient } from "@tanstack/query-core";
import { expect, test } from "vitest";

import { settingsKeys } from "../cache/settings.ts";
import { applyEvent } from "./events.ts";

const send = applyEvent;

test("a revoked session leaves the session list", () => {
  const client = new QueryClient();
  const session = (id: string) => ({ createdAt: 1, current: false, usedAt: 2, id });
  client.setQueryData(settingsKeys.sessions, [session("a"), session("b")]);
  send(client, { payload: { id: "a" }, type: "session.revoked" });
  expect(client.getQueryData<{ id: string }[]>(settingsKeys.sessions)?.map(({ id }) => id)).toEqual(
    ["b"],
  );
});

import { QueryClient } from "@tanstack/react-query";
import { expect, test } from "vitest";

import { applyEvent } from "./events.ts";
import { settingsKeys } from "./settings.ts";

const send = applyEvent;

test("a revoked session leaves the session list", () => {
  const client = new QueryClient();
  const session = (id: string) => ({ createdAt: 1, current: false, expiresAt: 2, id });
  client.setQueryData(settingsKeys.sessions, [session("a"), session("b")]);
  send(client, { payload: { id: "a" }, type: "session.revoked" });
  expect(client.getQueryData<{ id: string }[]>(settingsKeys.sessions)?.map(({ id }) => id)).toEqual(
    ["b"],
  );
});

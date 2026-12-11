import { QueryClient } from "@tanstack/query-core";
import { expect, test } from "vitest";

import { job, media } from "../fixtures.ts";
import { applyEvent } from "./events.ts";
import { keys } from "./queries.ts";

test("a gallery purge removes each item", () => {
  const client = new QueryClient();
  for (const id of [8, 9]) client.setQueryData(keys.item(id), media(id));
  applyEvent(client, { payload: { ids: [8, 9] }, type: "gallery.purged" });
  expect(client.getQueryData(keys.item(8))).toBeUndefined();
  expect(client.getQueryData(keys.item(9))).toBeUndefined();
});

test("a job changing state refreshes the models' live state", () => {
  const client = new QueryClient();
  client.setQueryData(keys.models, []);
  applyEvent(client, { payload: job(4), type: "job.queued" });
  expect(client.getQueryState(keys.models)?.isInvalidated).toBe(true);
});

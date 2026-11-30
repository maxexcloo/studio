import assert from "node:assert/strict";
import test from "node:test";

import { QueryClient } from "@tanstack/react-query";

import { motionIdeasQuery, nextStepsQuery } from "./suggestions.ts";

test("a missing prepared reply does not suppress a result's requested suggestions", async (t) => {
  const client = new QueryClient();
  const result = { id: "result", jobId: "job" };
  const idea = { label: "Drifting Leaves", request: "Add leaves drifting across the path." };
  const calls: boolean[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
    const savedOnly = Boolean(JSON.parse(String(options.body)).savedOnly);
    calls.push(savedOnly);
    return Response.json({ suggestions: savedOnly ? [] : [idea] });
  });
  for (const [prepared, requested] of [
    [nextStepsQuery(result, undefined, undefined, true), nextStepsQuery(result)],
    [motionIdeasQuery(result, true), motionIdeasQuery(result)],
  ]) {
    assert.deepEqual((await client.fetchQuery(prepared)).suggestions, []);
    assert.deepEqual((await client.fetchQuery(requested)).suggestions, [idea]);
    assert.deepEqual((await client.fetchQuery(requested)).suggestions, [idea]);
  }
  assert.deepEqual(calls, [true, false, true, false]);
});

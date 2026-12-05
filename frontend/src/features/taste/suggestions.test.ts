import { QueryClient } from "@tanstack/react-query";
import { expect, test, vi } from "vitest";

import { askMotionIdeas, askNextSteps, motionIdeasQuery, nextStepsQuery } from "./suggestions.ts";

test("a missing prepared reply does not suppress a result's requested suggestions", async () => {
  const client = new QueryClient();
  const result = { id: "result", jobId: "job" };
  const idea = { label: "Drifting Leaves", request: "Add leaves drifting across the path." };
  const calls: boolean[] = [];
  vi.stubGlobal("fetch", async (_url: string, options: RequestInit) => {
    const savedOnly = Boolean(JSON.parse(String(options.body)).savedOnly);
    calls.push(savedOnly);
    return Response.json({ suggestions: savedOnly ? [] : [idea] });
  });
  for (const [saved, get] of [
    [nextStepsQuery(result), () => askNextSteps(result)],
    [motionIdeasQuery(result), () => askMotionIdeas(result)],
  ] as const) {
    expect((await client.fetchQuery(saved)).suggestions).toStrictEqual([]);
    client.setQueryData(saved.queryKey, await get());
    expect((await client.fetchQuery(saved)).suggestions).toStrictEqual([idea]);
  }
  expect(calls).toStrictEqual([true, false, true, false]);
});

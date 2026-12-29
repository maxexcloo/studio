import { QueryClient, QueryObserver } from "@tanstack/query-core";
import { expect, test, vi } from "vitest";

import type { StudioEvent } from "../../api/types.gen.ts";
import { applyAssistantEvent, assistantKeys, assistantQueries } from "./assistant.ts";

test("next steps written in the background fill the item's menu for their mode", () => {
  const client = new QueryClient();
  const written = { mediaId: 4, mode: "", steps: [{ label: "Add Rain", request: "Add rain." }] };
  client.setQueryData(assistantKeys.nextSteps(4, ""), { status: "writing" });
  applyAssistantEvent(client, { payload: written, type: "assistant.next-steps" } as StudioEvent);
  expect(client.getQueryData(assistantKeys.nextSteps(4, ""))).toEqual(written);
});

test("a failure to write next steps counts when it comes before the answer that they are being written", async () => {
  const client = new QueryClient();
  const failed = { mediaId: 4, mode: "", error: "No reply" };
  const writing = { status: "writing" };
  const fail = () =>
    applyAssistantEvent(client, { payload: failed, type: "assistant.next-steps" } as StudioEvent);
  const fetched = vi.fn(async () => Response.json(writing, { status: 202 }));
  vi.stubGlobal("fetch", fetched);
  fetched.mockImplementationOnce(async () => {
    fail();
    return Response.json(writing, { status: 202 });
  });
  const ask = () => client.fetchQuery({ ...assistantQueries.nextSteps(4, ""), staleTime: 0 });
  expect(await ask()).toEqual(failed);
  // Asked again, the old failure gives way to the new writing.
  expect(await ask()).toEqual(writing);
  vi.unstubAllGlobals();
});

test("a recreation written in the background fills its item and model", () => {
  const client = new QueryClient();
  const written = { mediaId: 4, model: "krea", prompt: "A red barn at noon." };
  client.setQueryData(assistantKeys.recreation(4, "krea"), { status: "writing" });
  applyAssistantEvent(client, { payload: written, type: "assistant.recreation" } as StudioEvent);
  expect(client.getQueryData(assistantKeys.recreation(4, "krea"))).toEqual(written);
});

test("a trail step waits for its event, and a gap in the events leaves it unknown", async () => {
  const client = new QueryClient();
  const heard = (key: string) => {
    const results: { error: Error | null; jobs?: number[] }[] = [];
    new QueryObserver(client, assistantQueries.trailStep("trail:t1", key)).subscribe((r) =>
      results.push({ error: r.error, jobs: r.data?.jobIds }),
    );
    return results;
  };
  const written = heard("1"),
    lost = heard("2");
  expect([...written, ...lost]).toEqual([]);
  applyAssistantEvent(client, {
    payload: { jobIds: [7], key: "1", trail: "trail:t1", varied: false },
    type: "assistant.trail-step",
  } as StudioEvent);
  await vi.waitFor(() => expect(written.at(-1)).toEqual({ error: null, jobs: [7] }));
  expect(lost).toEqual([]);
  await client.invalidateQueries();
  await vi.waitFor(() => expect(lost.at(-1)?.error?.message).toMatch(/lost touch/));
});

import { QueryClient, QueryObserver } from "@tanstack/query-core";
import { expect, test, vi } from "vitest";

import type { StudioEvent } from "../../api/types.gen.ts";
import { createQueryClient } from "../cache/client.ts";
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

test("a refresh that finishes after leaving its item is there on return, over an older answer", async () => {
  const client = new QueryClient();
  const steps = (label: string) => ({ steps: [{ label, request: `${label}.` }] });
  const fresh = { context: "At dusk", mediaId: 4, mode: "edit", ...steps("Add Fog") };
  const finish = () =>
    applyAssistantEvent(client, { payload: fresh, type: "assistant.next-steps" } as StudioEvent);
  const fetched = vi.fn(async () => {
    finish();
    return Response.json(steps("Add Rain"));
  });
  vi.stubGlobal("fetch", fetched);
  // The answer read the old steps just before the refresh's event replaced them.
  const ask = (id: number) =>
    client.fetchQuery({ ...assistantQueries.nextSteps(id, "edit", "At dusk"), staleTime: 60_000 });
  expect(await ask(4)).toEqual(fresh);
  // On another item when the next refresh finishes, its own steps are the ones filled in.
  client.setQueryData(assistantKeys.nextSteps(5, "edit", "At dusk"), steps("Add Snow"));
  client.setQueryData(assistantKeys.nextSteps(4, "edit", "At dusk"), steps("Add Rain"));
  finish();
  expect(await ask(4)).toEqual(fresh);
  expect(await ask(5)).toEqual(steps("Add Snow"));
  expect(fetched).toHaveBeenCalledTimes(1);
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

test("the cloud's text models show while Radiance is away, and it is asked again until it answers", async () => {
  vi.useFakeTimers();
  const client = createQueryClient(() => {});
  const list = (unavailable: boolean, ...ids: string[]) => ({
    automatic: "",
    data: ids.map((id) => ({ id })),
    default: "",
    unavailable,
    vision: false,
  });
  const cloud = list(true, "cloud/glm");
  const whole = list(false, "local", "cloud/glm");
  let answer: object = cloud;
  const fetched = vi.fn(async () => Response.json(answer));
  vi.stubGlobal("fetch", fetched);
  const read = () => new QueryObserver(client, assistantQueries.models()).subscribe(() => {});
  let stop = read();
  const held = () => client.getQueryData(assistantKeys.models);
  const failing = () => client.getQueryState(assistantKeys.models)!.fetchFailureCount > 0;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(held()).toEqual(cloud);
  expect(failing()).toBe(true);
  expect(fetched.mock.calls.length).toBeGreaterThan(3);
  // Its last reader gone, as when the page changes, the next one takes the waiting up again.
  stop();
  stop = read();
  answer = whole;
  await vi.advanceTimersByTimeAsync(30_000);
  expect(held()).toEqual(whole);
  expect(failing()).toBe(false);
  // Away again, a whole list already held stays.
  answer = cloud;
  void client.invalidateQueries({ queryKey: assistantKeys.models });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(held()).toEqual(whole);
  expect(failing()).toBe(true);
  stop();
  client.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("a change to what they never want drops the ideas written before it, but none still being written", async () => {
  const client = new QueryClient();
  const steps = { steps: [{ label: "Hat On", request: "Add a hat." }] };
  const recreated = { mediaId: 4, model: "krea", prompt: "A hat" };
  const held = [
    assistantKeys.nextSteps(4, "edit"),
    assistantKeys.recreation(4, "krea"),
    assistantKeys.choices(["suggest", "krea", "a sailor"]),
    assistantKeys.choices(["ideas", "image"]),
  ];
  const kept = [assistantKeys.nextSteps(5, "edit"), assistantKeys.models];
  const change = (action: string) =>
    applyAssistantEvent(client, { payload: { action }, type: "taste.changed" } as StudioEvent);
  for (const key of held) client.setQueryData(key, key[1] === "recreation" ? recreated : steps);
  client.setQueryData(kept[0]!, { status: "writing" });
  client.setQueryData(kept[1]!, { data: [] });
  change("asks");
  for (const key of held) expect(client.getQueryData(key)).toBeDefined();

  // The menu last opened reads its own again, without showing what it held meanwhile.
  const fresh = { steps: [{ label: "Fog In", request: "Add fog." }] };
  const queryFn = vi.fn(async () => fresh);
  const menu = new QueryObserver(client, { queryFn, queryKey: held[0]!, staleTime: Infinity });
  const stop = menu.subscribe(() => {});
  change("preferences");
  for (const key of held) expect(client.getQueryData(key)).toBeUndefined();
  for (const key of kept) expect(client.getQueryData(key)).toBeDefined();
  await vi.waitFor(() => expect(menu.getCurrentResult().data).toEqual(fresh));
  expect(queryFn).toHaveBeenCalledTimes(1);
  stop();
});

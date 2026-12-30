import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { StoreJob, StoreQueueState } from "../../api/types.gen";
import { keys } from "../../data/cache/queries";
import { job, queueState } from "../../data/items/fixtures";

Object.assign(globalThis, { window: globalThis });
const { createRoot, flush } = await import("solid-js");
const { queryClient } = await import("../client/client");
const { within } = await import("../client/within.fixture");
const queue = await import("./jobs");

let answer: ((response: Response) => void) | undefined;
beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise<Response>((resolve) => (answer = resolve))),
  );
  queryClient.setQueryData<StoreJob[]>(keys.queueJobs, [
    job(14, { groupId: 2, line: 2 }),
    job(13, { groupId: 1, line: 1 }),
    job(12, { groupId: 1, status: "running" }),
    job(11, { groupId: 1, retryable: true, status: "failed" }),
  ]);
  queryClient.setQueryData(keys.queue, queueState({ failed: 1, queued: 2, running: 1 }));
});
afterEach(() => {
  queryClient.clear();
  vi.unstubAllGlobals();
});

const statuses = () =>
  queryClient.getQueryData<StoreJob[]>(keys.queueJobs)!.map((each) => [each.id, each.status]);
const state = () => queryClient.getQueryData<StoreQueueState>(keys.queue)!;
const before = [
  [14, "queued"],
  [13, "queued"],
  [12, "running"],
  [11, "failed"],
];
const refused = () => Response.json({ error: "Refused" }, { status: 409 });

/** Runs a control, giving what shows before Studio answers, then what shows once it refuses. */
async function refuse<T, R>(
  use: () => { mutate: (v: T) => Promise<unknown> },
  v: T,
  read: () => R,
) {
  const { control, dispose } = createRoot((dispose) => ({ control: within(use), dispose }));
  flush();
  const sent = control.mutate(v).catch(() => undefined);
  await vi.waitFor(() => expect(answer).toBeDefined());
  const shown = read();
  answer!(refused());
  answer = undefined;
  await sent;
  dispose();
  return [shown, read()];
}

test("pausing shows at once and is put back when refused", async () => {
  expect(await refuse(queue.usePauseQueue, true, () => state().paused)).toEqual([true, false]);
  expect(
    await refuse(queue.usePauseGroup, { group: 2, paused: true }, () => state().heldGroups),
  ).toEqual([[2], []]);
});

test("stopping drops waiting jobs and marks running ones, for all or one group", async () => {
  const [all, back] = await refuse(queue.useStopAll, undefined, statuses);
  expect(all).toEqual([
    [12, "cancelling"],
    [11, "failed"],
  ]);
  expect(back).toEqual(before);
  const [group] = await refuse(queue.useGroupStop, 1, statuses);
  expect(group).toEqual([
    [14, "queued"],
    [12, "cancelling"],
    [11, "failed"],
  ]);
  const [waiting, restored] = await refuse(queue.useGroupCancelWaiting, 1, statuses);
  expect(waiting).toEqual([
    [14, "queued"],
    [12, "running"],
    [11, "failed"],
  ]);
  expect(restored).toEqual(before);
});

test("clearing and retrying failed jobs show at once and are put back when refused", async () => {
  const cleared = before.slice(0, 3);
  const retried = [...cleared, [11, "queued"]];
  expect(await refuse(queue.useClearFailed, undefined, statuses)).toEqual([cleared, before]);
  expect(await refuse(queue.useGroupClearFailed, 1, statuses)).toEqual([cleared, before]);
  expect(await refuse(queue.useGroupClearFailed, 2, statuses)).toEqual([before, before]);
  expect(await refuse(queue.useRetry, 11, statuses)).toEqual([retried, before]);
  expect(await refuse(queue.useRetryFailed, undefined, statuses)).toEqual([retried, before]);
});

test("moving and speeding waiting jobs show at once and are put back when refused", async () => {
  const lines = () =>
    queryClient
      .getQueryData<StoreJob[]>(keys.queueJobs)!
      .slice(0, 2)
      .map((each) => each.line);
  expect(await refuse(queue.useMove, { ids: [14], position: 0 }, lines)).toEqual([
    [1, 2],
    [2, 1],
  ]);
  const speeds = () => queryClient.getQueryData<StoreJob[]>(keys.queueJobs)!.map((j) => j.speed);
  expect(await refuse(queue.useSetSpeed, { group: 2, speed: "fast" }, speeds)).toEqual([
    ["fast", undefined, undefined, undefined],
    [undefined, undefined, undefined, undefined],
  ]);
});

test("putting a refused change back keeps what events have said since", () => {
  const undo = queue.changeJobs((each) => (each.status === "queued" ? undefined : each));
  queryClient.setQueryData<StoreJob[]>(keys.queueJobs, (jobs) => [
    job(15),
    ...jobs!.filter((each) => each.id !== 12),
  ]);
  undo();
  expect(statuses()).toEqual([
    [15, "queued"],
    [14, "queued"],
    [13, "queued"],
    [11, "failed"],
  ]);
});

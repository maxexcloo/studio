import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { StorePromptRecord } from "../../../api/types.gen";
import { composerKeys } from "../../../data/prompts/composer";

const undoable = vi.hoisted(() => vi.fn());
vi.mock("../../../ui/notices/undo", () => ({ undoable }));
Object.assign(globalThis, { window: globalThis });
const { queryClient } = await import("../../../queries/client/client");
const { answering, sent } = await import("../../../queries/client/sent.fixture");
const recent = await import("./queries");

const prompt = (id: number, pinned = false) => ({ id, pinned }) as StorePromptRecord;
const images = composerKeys.prompts("prompt", "image", "");
const videos = composerKeys.prompts("prompt", "video", "");
const shown = (key: typeof images) =>
  queryClient.getQueryData<StorePromptRecord[]>(key)!.map((p) => (p.pinned ? -p.id : p.id));

beforeEach(() => {
  queryClient.setQueryData(images, [prompt(1, true), prompt(2), prompt(3)]);
  queryClient.setQueryData(videos, [prompt(4)]);
});
afterEach(() => {
  queryClient.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const refused = () => Response.json({ error: "Refused" }, { status: 409 });

test("forgetting or pinning a recent prompt changes it alone, and is put back when refused", async () => {
  await expect(sent(recent.useForget, prompt(2), refused())).rejects.toThrow("Refused");
  expect(shown(images)).toEqual([-1, 2, 3]);
  expect(await sent(recent.useForget, prompt(2))).toEqual([["DELETE /api/prompts/2"]]);
  expect(await sent(recent.usePin, prompt(3))).toEqual([
    ["PATCH /api/prompts/3", { pinned: true }],
  ]);
  expect(await sent(recent.usePin, prompt(1, true))).toEqual([
    ["PATCH /api/prompts/1", { pinned: false }],
  ]);
  expect(shown(images)).toEqual([1, -3]);
  expect(shown(videos)).toEqual([4]);
});

test("clearing Recent keeps pinned prompts and other kinds, and asks Studio only once Undo has passed", async () => {
  vi.useFakeTimers();
  const requests = answering();
  recent.clearRecent("prompt", "image");
  expect([shown(images), shown(videos)]).toEqual([[-1], [4]]);
  undoable.mock.lastCall![1]();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(shown(images)).toEqual([-1, 2, 3]);
  expect(requests).toEqual([]);

  recent.clearRecent("prompt", "image");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(requests).toEqual([["DELETE /api/prompts?field=prompt&kind=image"]]);
  expect(shown(images)).toEqual([-1]);
});

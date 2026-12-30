import { expect, test, vi } from "vitest";

import type { DreamCard, StoreJob } from "../../../api/types.gen";

vi.mock("../../../queries/account/events", () => ({ onEvent: () => {} }));

test("only an edit of a card's result holds its verdict", async () => {
  Object.assign(globalThis, { window: globalThis });
  const { createRoot, flush } = await import("solid-js");
  const { queries } = await import("../../../data/cache/queries");
  const { queryClient } = await import("../../../queries/client/client");
  const { useMaking } = await import("./making");
  const key = queries.queueJobs().queryKey;
  const before = queryClient.getQueryData(key);
  const queue = (...jobs: Partial<StoreJob>[]) => {
    queryClient.setQueryData(key, jobs.map((j, i) => ({ id: i + 1, ...j })) as StoreJob[]);
    flush();
  };
  const card = (...media: number[]) =>
    ({ id: 1, jobs: [{ media: media.map((id) => ({ id, kind: "video" })) }] }) as DreamCard;
  queue();
  const { dispose, making } = createRoot((dispose) => ({ dispose, making: useMaking() }));
  flush();
  // Fix & Run Again and Run Again queue as `recreate`.
  for (const action of ["recreate", "generate", "animate", "extend", "upscale", undefined])
    for (const status of ["queued", "running"]) {
      queue({ action, parentId: 7, status } as Partial<StoreJob>);
      expect(making(card(7)), `${action} ${status}`).toBe(false);
    }
  for (const status of ["queued", "running"]) {
    queue({ action: "edit", parentId: 7, status } as Partial<StoreJob>);
    expect(making(card(7)), status).toBe(true);
    // Any result of a card with several holds it, and no other card.
    expect(making(card(6, 7))).toBe(true);
    expect(making(card(8))).toBe(false);
  }
  expect(making()).toBe(false);
  queue({ action: "edit", parentId: 7, status: "failed" } as Partial<StoreJob>);
  expect(making(card(7))).toBe(false);
  queue();
  expect(making(card(7))).toBe(false);
  dispose();
  queryClient.setQueryData(key, before);
});

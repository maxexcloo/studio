import { expect, test, vi } from "vitest";

import { keys } from "../../../data/cache/queries";
import { job, media, pages } from "../../../data/items/fixtures";

vi.mock("../../../queries/account/events", () => ({ onEvent: () => {} }));
vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });

test("the open item follows its own record and the lists, not other queries' writes", async () => {
  Object.assign(globalThis, { window: globalThis });
  const { createEffect, createRoot, flush } = await import("solid-js");
  const { queryClient } = await import("../../../queries/client/client");
  const { within } = await import("../../../queries/client/within.fixture");
  const { useLiveItem } = await import("./live-item");
  queryClient.setQueryData(keys.item(5), media(5));
  queryClient.setQueryData(keys.media({}), pages([[media(5), media(4)]]));
  const seen: (string | undefined)[] = [];
  const { dispose, item } = createRoot((dispose) => {
    const item = within(() =>
      useLiveItem(
        () => 5,
        () => [],
      ),
    );
    createEffect(item, (now) => void seen.push(now?.verdict));
    return { dispose, item };
  });
  flush();
  const held = item();
  expect(held?.id).toBe(5);
  queryClient.setQueryData(keys.queueJobs, [job(1)]);
  queryClient.setQueryData(keys.item(4), media(4, { title: "Other" }));
  flush();
  expect(item()).toBe(held);
  expect(seen).toEqual(["neutral"]);
  queryClient.setQueryData(keys.item(5), media(5, { verdict: "star" }));
  flush();
  expect(seen).toEqual(["neutral", "star"]);
  dispose();
  queryClient.clear();
});

import { afterEach, expect, test, vi } from "vitest";

import { chatKeys } from "../conversation/cache";

vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
Object.assign(globalThis, { window: globalThis });
const { queryClient } = await import("../../../queries/client/client");
const { saveRead } = await import("./queries");

afterEach(() => {
  queryClient.clear();
  vi.unstubAllGlobals();
});

test("how far a chat was read is sent whole though the reader is leaving", async () => {
  const fetcher = vi.fn(
    async (_url: string, _init: RequestInit) => new Response(null, { status: 204 }),
  );
  vi.stubGlobal("fetch", fetcher);
  queryClient.setQueryData(chatKeys.reads, {});
  const read = { at: 5, message: 7 };
  saveRead("c", read);
  expect(queryClient.getQueryData(chatKeys.reads)).toEqual({ c: read });
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
  const [url, init] = fetcher.mock.calls[0];
  expect([init.method, url, init.body]).toEqual([
    "PUT",
    "/api/plugins/chat/conversations/c/read",
    JSON.stringify(read),
  ]);
  // Without it, a browser drops the request as the page unloads.
  expect(init.keepalive).toBe(true);
});

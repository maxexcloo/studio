import { expect, test, vi } from "vitest";

import { loadOlder } from "./older";

// Without a window the query reads as on a server.
Object.assign(globalThis, { window: globalThis });
const { createRoot, createSignal, flush } = await import("solid-js");
const { QueryClient, useInfiniteQuery } = await import("@tanstack/solid-query");

type Page = { items: number[]; nextCursor?: string };

/** A trail read through the query its session has, with the start of it always in view. */
const reading = (trails: Record<string, Page[]>) => {
  const client = new QueryClient();
  // A browser reports a target in view once, as the watch starts.
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private run: (entries: { isIntersecting: boolean }[]) => void) {}
      observe() {
        setTimeout(() => this.run([{ isIntersecting: true }]));
      }
      disconnect() {}
    },
  );
  const [trail, open] = createSignal(Object.keys(trails)[0]!);
  for (const [name, pages] of Object.entries(trails))
    client.setQueryData([name], { pages: [pages[0]], pageParams: [""] });
  const asked: string[] = [];
  const dispose = createRoot((dispose) => {
    const list = useInfiniteQuery(
      () => ({
        queryKey: [trail()],
        queryFn: ({ pageParam, queryKey: [name] }): Page => {
          asked.push(pageParam);
          return trails[name!]!.find((_, i, all) => all[i - 1]?.nextCursor === pageParam)!;
        },
        initialPageParam: "",
        getNextPageParam: (page: Page) => page.nextCursor,
        staleTime: Infinity,
      }),
      () => client,
    );
    const element = {} as Element;
    loadOlder(
      list,
      () => element,
      () => element,
    );
    return dispose;
  });
  flush();
  return { asked, dispose, open };
};

test("a short trail opened after another of as many pages loads all its older steps", async () => {
  const { asked, dispose, open } = reading({
    empty: [{ items: [] }],
    long: [
      { items: [6, 5], nextCursor: "5" },
      { items: [4, 3], nextCursor: "3" },
      { items: [2, 1] },
    ],
  });
  await new Promise((done) => setTimeout(done, 20));
  expect(asked).toEqual([]);
  open("long");
  flush();
  await vi.waitFor(() => expect(asked).toEqual(["5", "3"]));
  dispose();
  vi.unstubAllGlobals();
});

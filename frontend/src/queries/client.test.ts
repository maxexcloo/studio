import { expect, test } from "vitest";

test("a query going back to a cached key shows that key's data", async () => {
  // Solid Query takes its server path without a window.
  Object.assign(globalThis, { window: globalThis });
  const { createRoot, createSignal, flush } = await import("solid-js");
  const { useQuery } = await import("@tanstack/solid-query");
  const { queryClient } = await import("./client");
  type Counts = { aspects: { value: string; count: number }[] };
  queryClient.setQueryData<Counts>(["counts", "all"], {
    aspects: [{ value: "square", count: 643 }],
  });
  queryClient.setQueryData<Counts>(["counts", "one"], { aspects: [{ value: "square", count: 6 }] });
  const [key, setKey] = createSignal("all");
  const { dispose, square } = createRoot((dispose) => {
    const q = useQuery(
      () => ({ queryKey: ["counts", key()], queryFn: (): Counts => ({ aspects: [] }) }),
      () => queryClient,
    );
    return { dispose, square: () => q.data?.aspects[0]?.count };
  });
  const after = (k: string) => (setKey(k), flush(), square());
  flush();
  expect(square()).toBe(643);
  expect(after("one")).toBe(6);
  expect(after("all")).toBe(643);
  dispose();
});

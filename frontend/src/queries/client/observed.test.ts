import { expect, test } from "vitest";

test("an observed query gives the cached data itself, and an unrelated write leaves it", async () => {
  Object.assign(globalThis, { window: globalThis });
  const { createRoot, flush } = await import("solid-js");
  const { queryClient } = await import("./client");
  const { useObserved, useObservedPages } = await import("./observed");
  type Row = { id: number; name: string };
  const cached = <T>(key: string) => queryClient.getQueryData<T>([key]);
  queryClient.setQueryData<Row[]>(
    ["observed"],
    [
      { id: 1, name: "a" },
      { id: 2, name: "b" },
    ],
  );
  queryClient.setQueryData(["observed-pages"], { pageParams: [0], pages: [[{ id: 1 }]] });
  const { dispose, pages, rows } = createRoot((dispose) => ({
    dispose,
    pages: useObservedPages(() => ({
      getNextPageParam: () => undefined,
      initialPageParam: 0,
      queryFn: () => [{ id: 1 }],
      queryKey: ["observed-pages"],
      staleTime: Infinity,
    })),
    rows: useObserved(() => ({
      queryFn: (): Row[] => [],
      queryKey: ["observed"],
      staleTime: Infinity,
    })),
  }));
  flush();
  expect(rows.data).toBe(cached("observed"));
  expect(pages.data).toBe(cached("observed-pages"));
  const second = rows.data![1];
  queryClient.setQueryData<Row[]>(["observed"], (list) => list!.with(0, { id: 1, name: "c" }));
  await Promise.resolve();
  flush();
  expect(rows.data).toBe(cached("observed"));
  expect(rows.data![0]!.name).toBe("c");
  expect(rows.data![1]).toBe(second);
  dispose();
});

test("follows a key that changed before its reader was first shown", async () => {
  const { createRoot, createSignal, flush } = await import("solid-js");
  const { queryClient } = await import("./client");
  const { useObserved } = await import("./observed");
  const [key, setKey] = createSignal("before");
  const { dispose, read } = createRoot((dispose) => ({
    dispose,
    read: useObserved(() => ({
      initialData: [] as string[],
      queryFn: (): string[] => [],
      queryKey: ["observed-key", key()],
    })),
  }));
  setKey("after");
  flush();
  queryClient.setQueryData<string[]>(["observed-key", "after"], ["a"]);
  await Promise.resolve();
  flush();
  expect(read.data).toEqual(["a"]);
  dispose();
});

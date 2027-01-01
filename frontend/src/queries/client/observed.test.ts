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

test("a list read to its end stops at a page that fails, and waits while it is off", async () => {
  const { createRoot, createSignal, flush } = await import("solid-js");
  const { queryClient } = await import("./client");
  const { readToEnd, useObservedPages } = await import("./observed");
  const turns = async () => {
    for (let turn = 0; turn < 20; turn++) {
      await new Promise((done) => setTimeout(done));
      flush();
    }
  };
  const asked: number[] = [];
  const [on, setOn] = createSignal(false);
  const dispose = createRoot((dispose) => {
    const list = useObservedPages(() => ({
      getNextPageParam: (page: number) => page + 1,
      initialPageParam: 0,
      queryFn: ({ pageParam }: { pageParam: number }) => {
        asked.push(pageParam);
        // One asked for endlessly would never let the test end.
        if (asked.length > 9) return new Promise<number>(() => {});
        if (pageParam === 3) throw new Error("Studio can't answer");
        return pageParam;
      },
      queryKey: ["observed-end"],
    }));
    readToEnd(list, on);
    return dispose;
  });
  await turns();
  expect(asked).toEqual([0]);
  setOn(true);
  await turns();
  expect(asked).toEqual([0, 1, 2, 3]);
  expect(queryClient.getQueryData(["observed-end"])).toMatchObject({ pages: [0, 1, 2] });
  dispose();
});

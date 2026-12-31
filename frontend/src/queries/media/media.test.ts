import { afterEach, expect, test, vi } from "vitest";

import { media, pages } from "../../data/items/fixtures";

vi.mock("../account/events", () => ({ onEvent: () => {} }));
vi.mock("../models/models", () => ({ useVisionModel: () => () => undefined }));

test("useMediaList sees cache writes that land in the same millisecond", async () => {
  Object.assign(globalThis, { window: globalThis });
  const { createEffect, createRoot, flush } = await import("solid-js");
  const { queries } = await import("../../data/cache/queries");
  const { queryClient } = await import("../client/client");
  const { useMediaList } = await import("./media");
  const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
  try {
    const filter = { kind: "image", sort: "newest" } as const;
    const key = queries.media(filter).queryKey;
    const item = (id: number) => ({ id, kind: "image", createdAt: id }) as never;
    const set = (...ids: number[]) =>
      queryClient.setQueryData(key, { pages: [{ items: ids.map(item) }], pageParams: [undefined] });
    set(1);
    let ids: number[] = [];
    const dispose = createRoot((dispose) => {
      const list = useMediaList(() => filter);
      createEffect(
        () => list.items().map((m) => m.id),
        (next) => void (ids = next),
      );
      return dispose;
    });
    flush();
    expect(ids).toEqual([1]);
    set(2, 1);
    flush();
    expect(ids).toEqual([2, 1]);
    set(3, 2, 1);
    flush();
    expect(ids).toEqual([3, 2, 1]);
    dispose();
  } finally {
    now.mockRestore();
  }
});

const load = async () => {
  Object.assign(globalThis, { window: globalThis });
  const solid = await import("solid-js");
  const { keys, queries } = await import("../../data/cache/queries");
  const { queryClient } = await import("../client/client");
  return { ...solid, ...(await import("./media")), keys, queries, queryClient };
};
const turn = () => new Promise((resolve) => setTimeout(resolve));
const answer = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" }, status });
/** Holds the gallery's requests open until the test answers them; others, from files run before, hang. */
function held() {
  const open: { url: string; answer: (status: number, body: unknown) => void }[] = [];
  vi.stubGlobal(
    "fetch",
    (url: string) =>
      new Promise<Response>((resolve) => {
        if (url.startsWith("/api/media"))
          open.push({ url, answer: (status, body) => resolve(answer(status, body)) });
      }),
  );
  return open;
}
afterEach(() => vi.unstubAllGlobals());

test("a list waits for its first page, then keeps it, marked as such, while a changed filter loads", async () => {
  const { createEffect, createRoot, createSignal, flush, useMediaList } = await load();
  const requests = held();
  const seen: number[][] = [];
  const [q, setQ] = createSignal("first");
  let list!: ReturnType<typeof useMediaList>;
  const dispose = createRoot((dispose) => {
    list = useMediaList(() => ({ kind: "image", q: q() }));
    createEffect(
      () => list.items().map((m) => m.id),
      (ids) => void seen.push(ids),
    );
    return dispose;
  });
  flush();
  await turn();
  expect(seen).toEqual([]);
  expect(list.isPending).toBe(true);
  expect(requests).toHaveLength(1);
  requests[0]!.answer(200, { items: [media(2), media(1)], close: [1], ranked: true });
  await turn();
  flush();
  expect(seen).toEqual([[2, 1]]);
  expect([list.isPlaceholderData, list.ranked(), [...list.close()]]).toEqual([false, true, [1]]);

  setQ("second");
  flush();
  await turn();
  expect(requests).toHaveLength(2);
  expect(list.items().map((m) => m.id)).toEqual([2, 1]);
  expect([list.isPlaceholderData, list.isPending, list.hasNextPage]).toEqual([true, false, false]);
  requests[1]!.answer(200, { items: [media(3)] });
  await turn();
  flush();
  expect(seen).toEqual([[2, 1], [3]]);
  expect(list.isPlaceholderData).toBe(false);
  dispose();
});

test.each(["first", "last"])(
  "a view changed while its first page loads shows the new one's items, landing %s",
  async (order) => {
    const {
      createEffect,
      createMemo,
      createComponent,
      Loading,
      createRenderEffect,
      createRoot,
      createSignal,
      flush,
      useMediaList,
    } = await load();
    const requests = held();
    const shown: (number[] | string)[] = [];
    const [q, setQ] = createSignal(`early ${order}`);
    // As the gallery reads it: within its Loading, keeping its items while another list is on its way.
    const dispose = createRoot((dispose) => {
      const View = () => {
        const list = useMediaList(() => ({ kind: "image", q: q() }));
        const items = createMemo<ReturnType<typeof list.items>>((was) =>
          was && list.isPlaceholderData ? was : list.items(),
        );
        const cells = createMemo(() => [q(), ...items().map((m) => m.id)].join());
        createEffect(cells, () => {});
        return cells as never;
      };
      const view = createComponent(Loading, {
        fallback: "loading",
        get children() {
          return createComponent(View, {});
        },
      });
      createRenderEffect(
        () => {
          let at: unknown = view;
          while (typeof at === "function") at = (at as () => unknown)();
          return at as string;
        },
        (at) => void shown.push(at),
      );
      return dispose;
    });
    flush();
    await turn();
    setQ(`late ${order}`);
    flush();
    await turn();
    expect(requests).toHaveLength(2);
    const late = async () => {
      requests[1]!.answer(200, { items: [media(2)] });
      await turn();
      flush();
    };
    if (order === "first") {
      await late();
      expect(shown.at(-1)).toBe("late first,2");
    }
    requests[0]!.answer(200, { items: [media(1)] });
    await turn();
    flush();
    if (order === "last") await late();
    expect(shown.at(-1)).toBe(`late ${order},2`);
    dispose();
  },
);

test("a next page starting to load leaves the items as they are", async () => {
  const { createEffect, createRoot, flush, keys, queryClient, useMediaList } = await load();
  const requests = held();
  const filter = { kind: "image", q: "paging" };
  queryClient.setQueryData(keys.media(filter), pages([[media(9)]], "next"));
  let runs = 0,
    list!: ReturnType<typeof useMediaList>;
  const dispose = createRoot((dispose) => {
    list = useMediaList(() => filter);
    createEffect(
      () => list.items(),
      () => void runs++,
    );
    return dispose;
  });
  flush();
  expect([runs, list.hasNextPage]).toEqual([1, true]);
  void list.fetchNextPage();
  flush();
  await turn();
  expect([runs, list.isFetchingNextPage]).toEqual([1, true]);
  requests[0]!.answer(200, { items: [media(8)] });
  await turn();
  flush();
  expect([runs, list.isFetchingNextPage]).toEqual([2, false]);
  expect(list.items().map((m) => m.id)).toEqual([9, 8]);
  // The pages are the cache's own, so nothing is copied as they grow.
  expect(list.data).toBe(queryClient.getQueryData(keys.media(filter)));
  dispose();
});

test("a list whose first page fails throws to its reader", async () => {
  const { createEffect, createRoot, flush, useMediaList } = await load();
  const requests = held();
  const failed = vi.fn();
  const dispose = createRoot((dispose) => {
    const list = useMediaList(() => ({ kind: "image", q: "refused" }));
    createEffect(() => list.items(), { effect: () => {}, error: failed });
    return dispose;
  });
  flush();
  await turn();
  requests[0]!.answer(400, { error: "No such filter" });
  await turn();
  flush();
  expect(failed).toHaveBeenCalled();
  expect(String(failed.mock.calls[0]![0])).toContain("No such filter");
  dispose();
});

test("a bulk action shows at once and puts back only what Studio refused", async () => {
  const { createRoot, flush, keys, queryClient, useBulk } = await load();
  const requests = held();
  // Its own IDs, as files run before may have read others into the shared cache.
  const key = keys.media({ kind: "image", set: "7" });
  const listed = () =>
    queryClient
      .getQueryData<ReturnType<typeof pages<ReturnType<typeof media>>>>(key)!
      .pages.flatMap((p) => p.items!.map((m) => [m.id, m.verdict]));
  queryClient.setQueryData(
    key,
    pages([[5_0033, 5_0032, 5_0031].map((id) => media(id, { setId: 7 }))]),
  );
  const { bulk, dispose } = createRoot((dispose) => ({ bulk: useBulk(), dispose }));
  flush();
  const liked = bulk.mutate({ action: "star", ids: [5_0033, 5_0032] });
  expect(listed()).toEqual([
    [5_0033, "star"],
    [5_0032, "star"],
    [5_0031, "neutral"],
  ]);
  await turn();
  requests[0]!.answer(200, [{ id: 5_0033 }, { id: 5_0032, error: "Item not found" }]);
  await liked;
  expect(listed()).toEqual([
    [5_0033, "star"],
    [5_0032, "neutral"],
    [5_0031, "neutral"],
  ]);

  // Select All names no items, so what it stands for is given apart and never sent.
  const removed = bulk.mutate({ action: "delete", query: "kind=image", shown: [5_0033, 5_0031] });
  expect(listed()).toEqual([[5_0032, "neutral"]]);
  await turn();
  requests[1]!.answer(500, { error: "Studio could not complete the request" });
  await expect(removed).rejects.toThrow();
  expect(listed()).toEqual([
    [5_0033, "star"],
    [5_0032, "neutral"],
    [5_0031, "neutral"],
  ]);
  dispose();
});

test("importing from an address sends that address", async () => {
  Object.assign(globalThis, { window: globalThis });
  const { sent } = await import("../client/sent.fixture");
  const { useImportUrl } = await import("./media");
  const url = "https://example.com/gum.png?size=2&v=1";
  expect(await sent(useImportUrl, url)).toEqual([["POST /api/media/import/url", { url }]]);
  vi.unstubAllGlobals();
});

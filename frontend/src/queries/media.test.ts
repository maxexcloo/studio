import { expect, test, vi } from "vitest";

vi.mock("./events", () => ({ onEvent: () => {} }));
vi.mock("./models", () => ({ useVisionModel: () => () => undefined }));

test("useMediaList sees cache writes that land in the same millisecond", async () => {
  Object.assign(globalThis, { window: globalThis });
  const { createEffect, createRoot, flush } = await import("solid-js");
  const { queries } = await import("../data/core");
  const { queryClient } = await import("./client");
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

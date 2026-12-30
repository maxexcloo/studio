import { createMemo, createSignal, untrack } from "solid-js";

import type { StoreMedia } from "../../../api/types.gen";
import { cachedMedia, deleted, readMedia } from "../../../queries/media/media";
import type { Source } from "./paging";

/** How many items are read at a time. */
const PAGE = 100;

/**
 * An open viewer's order once its list changes to `next`: what it held stays where it was, so
 * nothing moves or is passed over, what comes before all of it joins the front and the rest the end.
 */
export function joined(was: number[] | undefined, next: number[]) {
  if (!was?.length) return next;
  const held = new Set(was);
  const first = next.findIndex((id) => held.has(id));
  const front = first < 0 ? [] : next.slice(0, first);
  const end = next.slice(Math.max(first, 0)).filter((id) => !held.has(id));
  return front.length || end.length ? [...front, ...was, ...end] : was;
}

/** The unbroken stretch of `order` around `start` that has been read, as [from, until). */
export function stretch(order: number[], read: { has: (id: number) => boolean }, start: number) {
  const at = order.indexOf(start);
  let from = at,
    until = at;
  if (at < 0) return [0, 0] as const;
  while (until < order.length && read.has(order[until]!)) until++;
  if (until > at) while (from > 0 && read.has(order[from - 1]!)) from--;
  return [from, until] as const;
}

/**
 * A viewer's items by their ids, however many: read a page at a time outwards from `start`, the item
 * it opened on, as it nears either end. `ids` is undefined until known, when `start` shows alone,
 * and may grow. One that is gone is passed over.
 */
export function useListed(ids: () => number[] | undefined, start: number) {
  const [read, setRead] = createSignal<ReadonlyMap<number, StoreMedia | undefined>>(new Map());
  // Written as the first read starts, while the viewer is still being made.
  const [busy, setBusy] = createSignal({ next: false, previous: false }, { ownedWrite: true });
  const [failed, setFailed] = createSignal(false, { ownedWrite: true });
  const order = createMemo<number[]>((was) => {
    const all = ids() ?? [];
    // An item its list doesn't hold still opens, where its age puts it.
    const at = all.findIndex((id) => id > start);
    return joined(
      was,
      all.includes(start) ? all : all.toSpliced(at < 0 ? all.length : at, 0, start),
    );
  });
  const span = createMemo(() => stretch(order(), read(), start));
  const gone = (id: number) => deleted().has(id) || (read().has(id) && !read().get(id));
  const items = createMemo(() =>
    order()
      .slice(...span())
      .flatMap((id) => (gone(id) ? [] : read().get(id)!)),
  );
  const load = async (side: "next" | "previous", want: number[]) => {
    if (!want.length) return;
    setBusy((b) => ({ ...b, [side]: true }));
    setFailed(false);
    try {
      await readMedia(want.filter((id) => !cachedMedia(id)));
      // Kept here, as the cache drops what nothing shows.
      const got = want.map((id) => [id, cachedMedia(id)] as const);
      setRead((all) => new Map([...all, ...got]));
    } catch {
      setFailed(true);
    }
    setBusy((b) => ({ ...b, [side]: false }));
  };
  const first = untrack(order);
  const at = first.indexOf(start);
  void load("next", first.slice(Math.max(0, at - PAGE / 2), at + PAGE / 2));
  const source: Source = {
    get isPending() {
      return !read().has(start) && !failed();
    },
    get isSuccess() {
      return read().has(start);
    },
    get data() {
      return { pages: [{ items: items() }] };
    },
    get hasNextPage() {
      return span()[1] < order().length;
    },
    get isFetchingNextPage() {
      return busy().next;
    },
    get isFetchNextPageError() {
      return failed();
    },
    get hasPreviousPage() {
      return span()[0] > 0;
    },
    get isFetchingPreviousPage() {
      return busy().previous;
    },
    fetchNextPage: () =>
      load(
        "next",
        untrack(() => order().slice(span()[1], span()[1] + PAGE)),
      ),
    fetchPreviousPage: () =>
      load(
        "previous",
        untrack(() => order().slice(Math.max(0, span()[0] - PAGE), span()[0])),
      ),
  };
  /** "37 / 240": an item's place among them all, not only those read; none until they are known. */
  const place = (id: number) => {
    if (!ids()) return "";
    const all = order().filter((each) => !gone(each));
    const i = all.indexOf(id);
    return i < 0 ? "" : `${i + 1} / ${all.length}`;
  };
  return Object.assign(source, { place });
}

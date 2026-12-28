// What the creators followed made, joined as one listing: Civitai lists one creator at a time.
import type { CivitaiItem, CivitaiModel } from "../../../api/types.gen.ts";

export type Listing = { hasNext: boolean; nextCursor: string };
export type Cursor = { cursor?: string; page?: string };

/** Civitai pages by cursor where it gives one, else by page number, `read` pages in. */
export const nextCursor = (last: Listing, read: number): Cursor | undefined =>
  !last.hasNext
    ? undefined
    : last.nextCursor
      ? { cursor: last.nextCursor }
      : { page: String(read + 1) };

/** What a sort puts first: the item with the highest figure. */
type Order<T> = (item: T) => number;
const date = (at?: string) => Date.parse(at ?? "") || 0;
const likes = (m: CivitaiModel) => m.stats?.thumbsUpCount ?? 0;
/** Civitai's sorts by the figure each goes by. Most Collected has none, as Civitai doesn't give its count. */
export const MODEL_ORDER: Record<string, Order<CivitaiModel>> = {
  "Highest Rated": likes,
  "Most Liked": likes,
  "Most Downloaded": (m) => m.stats?.downloadCount ?? 0,
  Newest: (m) => date(m.publishedAt),
  Oldest: (m) => -date(m.publishedAt),
};
export const MEDIA_ORDER: Record<string, Order<CivitaiItem>> = {
  "Most Reactions": ({ stats: s }) =>
    s ? s.likeCount + s.heartCount + s.laughCount + s.cryCount : 0,
  "Most Comments": (i) => i.stats?.commentCount ?? 0,
  Newest: (i) => date(i.createdAt),
  Oldest: (i) => -date(i.createdAt),
};
export const inOrder = <T>(items: T[], order: Order<T>) =>
  items.toSorted((a, b) => order(b) - order(a));

/** One creator's listing as far as it is read: what is still to show, and where it reads on from. */
type Lane<T> = { creator: string; held: T[]; read: number; next?: Cursor };
export const lanesOf = <T>(creators: string[]): Lane<T>[] =>
  creators.map((creator) => ({ creator, held: [], read: 0, next: {} }));
type Followed<T> = Listing & { items: T[]; lanes: Lane<T>[] };
export const nextLanes = <T>(last: Followed<T>) => (last.hasNext ? last.lanes : undefined);

/** Enough for a page, once more would mean asking Civitai again. */
const PAGE = 40;
/** The most times one page asks a creator, whose pages may hold nothing the account may see. */
const ROUNDS = 5;

/**
 * The next page of every creator's listing in one order. The best of their next items is only known
 * once each has one, so it reads on for the creators who have run out and for no others, four at
 * once to stay within Civitai's rate limit.
 */
export async function followedPage<T>(
  from: Lane<T>[],
  read: (creator: string, at: Cursor) => Promise<Listing & { items: T[] | null }>,
  order: Order<T>,
): Promise<Followed<T>> {
  const lanes = from.map((l) => ({ ...l, held: [...l.held] }));
  const items: T[] = [];
  for (let round = 0; ; round++) {
    const out = lanes.filter((l) => !l.held.length && l.next);
    if (out.length && (items.length >= PAGE || round === ROUNDS)) break;
    for (let i = 0; i < out.length; i += 4)
      await Promise.all(
        out.slice(i, i + 4).map(async (l) => {
          const page = await read(l.creator, l.next!);
          l.held = [...(page.items ?? [])];
          l.next = nextCursor(page, ++l.read);
        }),
      );
    if (lanes.some((l) => !l.held.length && l.next)) continue;
    while (lanes.every((l) => l.held.length || !l.next)) {
      const live = lanes.filter((l) => l.held.length);
      if (!live.length) break;
      const best = live.reduce((a, b) => (order(b.held[0]!) > order(a.held[0]!) ? b : a));
      items.push(best.held.shift()!);
    }
    if (!lanes.some((l) => l.next)) break;
  }
  const left = lanes.filter((l) => l.held.length || l.next);
  return { items, lanes: left, hasNext: left.length > 0, nextCursor: "" };
}

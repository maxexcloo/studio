// What a post made from Studio says and holds, apart from how it is drawn.
import type { CivitaiPost, CivitaiPostNotices } from "../../api/types.gen";

/** The most items Civitai takes in a post. */
export const POST_MOST = 20;

/** The newest post of exactly these items, in any order. */
export const postOf = (posts: CivitaiPost[], ids: number[]) =>
  posts.find(
    (p) => p.media?.length === ids.length && ids.every((id) => (p.media ?? []).includes(id)),
  );

/** The posts on Civitai that hold an item, newest first. */
export const postsWith = (posts: CivitaiPost[], id: number) =>
  posts.filter((p) => !!p.url && !!p.media?.includes(id));

/** What to know before posting, a line for each kind of item; `total` is how many are chosen. */
export function noticesOf(notices: CivitaiPostNotices, total: number): string[] {
  const line = (ids: number[] | null, one: string, many: string) =>
    !ids?.length
      ? []
      : [
          total === 1
            ? `This is ${one}`
            : ids.length === 1
              ? `1 is ${one}`
              : `${ids.length} are ${many}`,
        ];
  return [
    ...line(notices.hidden, "hidden in your gallery.", "hidden in your gallery."),
    ...line(
      notices.references,
      "made from a reference or character, so it may show someone.",
      "made from references or characters, so they may show someone.",
    ),
    ...line(
      notices.imported,
      "imported, so it may be someone else's work.",
      "imported, so they may be someone else's work.",
    ),
  ];
}

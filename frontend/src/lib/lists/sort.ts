/** Compares text A–Z, reading numbers by value, so v2 comes before v10. */
export const collate = new Intl.Collator(undefined, { numeric: true }).compare;

/** Orders items A–Z by their name. */
export const byName = (a: { name: string }, b: { name: string }) => collate(a.name, b.name);

/** A copy of a list sorted A–Z by the name each item shows. */
export const sortedBy = <T>(items: readonly T[] | null | undefined, name: (item: T) => string) =>
  [...(items ?? [])].sort((a, b) => collate(name(a), name(b)));

/** Orders items A–Z by their name. */
export const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

/** A copy of a list sorted A–Z by the name each item shows. */
export const sortedBy = <T>(items: readonly T[] | null | undefined, name: (item: T) => string) =>
  [...(items ?? [])].sort((a, b) => name(a).localeCompare(name(b)));

type Plain = Record<string, unknown>;

const plain = (value: unknown): value is Plain =>
  !!value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
const record = (value: unknown): value is Plain => plain(value) && "id" in value;

/**
 * `next` with every part equal to `last`'s kept as the object `last` holds, and every other part
 * copied, so no two queries hold one object. Records are matched by ID, unlike TanStack Query's own
 * sharing, which goes by position: once a list gained or lost a row, two records could hold one
 * nested object, and a change to either then showed on both or on neither.
 */
export function share(last: unknown, next: unknown): unknown {
  if (last === next) return last;
  if (Array.isArray(next)) {
    const was: unknown[] = Array.isArray(last) ? last : [];
    const held = new Map(was.filter(record).map((each) => [each.id, each]));
    const shared = next.map((each, i) =>
      share(record(each) ? held.get(each.id) : record(was[i]) ? undefined : was[i], each),
    );
    const same = was === last && was.length === shared.length;
    return same && shared.every((each, i) => each === was[i]) ? last : shared;
  }
  if (!plain(next)) return next;
  const was = plain(last) && last.id === next.id ? last : {};
  const entries = Object.entries(next).map(
    ([key, value]) => [key, share(was[key], value)] as const,
  );
  const same = was === last && Object.keys(was).length === entries.length;
  return same && entries.every(([key, value]) => key in was && value === was[key])
    ? last
    : Object.fromEntries(entries);
}

type Plain = Record<string, unknown>;

const plain = (value: unknown): value is Plain =>
  !!value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
const record = (value: unknown): value is Plain => plain(value) && "id" in value;

/** Whether two cached values read the same, a field left out being the same as an undefined one. */
export function equal(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) || Array.isArray(b))
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((each, i) => equal(each, b[i]))
    );
  return !!a && !!b && typeof a === "object" && typeof b === "object" && sameBut(a, b);
}

/** Whether two records hold the same in every field but `skip`. */
export function sameBut(a: object, b: object, skip?: ReadonlySet<string>) {
  const was = a as Plain,
    now = b as Plain;
  for (const key in was) if (!skip?.has(key) && !equal(was[key], now[key])) return false;
  for (const key in now)
    if (!(key in was) && !skip?.has(key) && now[key] !== undefined) return false;
  return true;
}

/**
 * The cached record each shared record was last found equal to or copied from. Cached data is never
 * changed in place, so meeting the same pair again needs no second look: without it, every page
 * that lands on a long listing compared every loaded record, field by field, once per reader.
 */
const source = new WeakMap<Plain, Plain>();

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
    // Most records keep their place; the rest are looked up by ID.
    let held: Map<unknown, Plain> | undefined;
    const kept = (each: Plain, i: number) => {
      const at = was[i];
      if (record(at) && at.id === each.id) return at;
      held ??= new Map(was.filter(record).map((each) => [each.id, each]));
      return held.get(each.id);
    };
    const shared = next.map((each, i) =>
      share(record(each) ? kept(each, i) : record(was[i]) ? undefined : was[i], each),
    );
    const same = was === last && was.length === shared.length;
    return same && shared.every((each, i) => each === was[i]) ? last : shared;
  }
  if (!plain(next)) return next;
  const was = plain(last) && last.id === next.id ? last : {};
  if (source.get(was) === next) return last;
  const entries = Object.entries(next).map(
    ([key, value]) => [key, share(was[key], value)] as const,
  );
  const same = was === last && Object.keys(was).length === entries.length;
  const shared =
    same && entries.every(([key, value]) => key in was && value === was[key])
      ? was
      : Object.fromEntries(entries);
  if ("id" in next) source.set(shared, next);
  return shared;
}

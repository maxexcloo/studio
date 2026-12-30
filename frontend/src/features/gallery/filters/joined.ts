import type { StoreFacetValue } from "../../../api/types.gen";

/** A facet's value, with every value that reads as it does. */
export type Joined = StoreFacetValue & { ids: string[] };

/** Values as chips: those that read the same are one, which stands for them all. */
export function joined(values: StoreFacetValue[], name: (v: StoreFacetValue) => string): Joined[] {
  const by = new Map<string, Joined>();
  for (const v of values) {
    const same = by.get(name(v));
    if (same) {
      same.ids.push(v.value);
      same.count += v.count;
    } else by.set(name(v), { ...v, ids: [v.value] });
  }
  return [...by.values()];
}

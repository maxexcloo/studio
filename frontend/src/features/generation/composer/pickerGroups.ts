import { type Profile } from "studio-web";

/**
 * Model pickers group by family, A–Z, then Other for models no family names, then Cloud. Within a
 * group, Library models come before Radiance builds that have no Library record, each A–Z.
 */
export function pickerGroups(profiles: Profile[]) {
  const groups = new Map<string, Profile[]>();
  for (const profile of profiles) {
    const group = profile.cloud ? "Cloud" : (profile.familyName ?? "Other");
    groups.set(group, [...(groups.get(group) ?? []), profile]);
  }
  const rank = (group: string) => (group === "Cloud" ? 2 : group === "Other" ? 1 : 0);
  return [...groups]
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([group, items]) => ({
      group,
      items: items.sort(
        (a, b) =>
          Number(Boolean(a.build)) - Number(Boolean(b.build)) || a.name.localeCompare(b.name),
      ),
    }));
}

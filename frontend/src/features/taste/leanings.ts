import type { StudioResponse, TasteProfile } from "../../api/types.gen";
import { likeRateMinimum } from "../../data/models/models";
import { count } from "../../lib/values/format";

type LikeRatesData = StudioResponse<"GET /api/plugins/dream/like-rates">;

/** Something Studio learnt, once however many ways it was learnt. */
export type Entry = {
  kind: string;
  id: string;
  /** Its name where the server gives one, as for a model. */
  name?: string;
  /** Where it came from, such as "Asked 4 Times". */
  from: string[];
  /** What was asked for or against, which Remove forgets. */
  ask?: number;
};

/** What of the themes fell back, once there are some; until then there is nothing to say of them. */
export const themesNote = ({ learnt }: TasteProfile) =>
  [...(learnt.liked ?? []), ...(learnt.disliked ?? [])].some((t) => t.kind === "themes")
    ? learnt.lost
    : undefined;

/**
 * What Studio learnt for and against: from requests, then from ratings and creations, then from
 * Dream's verdicts, where a model, LoRA or tag liked at least as often as its kind on the whole
 * counts for it. One learnt several ways is one entry, on the side the first of those puts it.
 */
export function learntOf(profile: TasteProfile, rates?: LikeRatesData) {
  const towards = new Map<string, Entry>();
  const away = new Map<string, Entry>();
  const add = (side: Map<string, Entry>, { from, ...entry }: Entry) => {
    const key = `${entry.kind}:${entry.id.toLowerCase()}`;
    const known = towards.get(key) ?? away.get(key);
    if (known) {
      known.from.push(...from);
      known.name ??= entry.name;
      known.ask ??= entry.ask;
    } else side.set(key, { ...entry, from: [...from] });
  };
  for (const a of (profile.asks ?? []).filter((a) => !a.suggested)) {
    const asked = `Asked ${count(a.count, "Time")}`;
    add(a.kind === "want" ? towards : away, {
      kind: "words",
      id: a.phrase,
      from: a.kind === "want" ? [asked] : ["Left Out Everywhere", asked],
      ask: a.id,
    });
  }
  for (const [side, traits] of [
    [towards, profile.learnt.liked],
    [away, profile.learnt.disliked],
  ] as const)
    for (const t of traits ?? [])
      add(side, {
        kind: t.kind,
        id: t.name,
        name: t.modelName,
        from: ["Ratings & Creations"],
      });
  for (const [kind, list] of [
    ["loras", rates?.loras],
    ["models", rates?.profiles],
    ["tags", rates?.tags],
  ] as const) {
    const all = list ?? [];
    const sum = (of: "liked" | "decided") => all.reduce((n, r) => n + r[of], 0);
    const usual = sum("liked") / sum("decided");
    for (const r of all) {
      const told = r.decided >= likeRateMinimum;
      const from = [
        told && `Liked ${r.liked} of ${r.decided} in Dream`,
        r.strength && `Best at ${r.strength}`,
      ].filter((f): f is string => !!f);
      if (from.length)
        add(!told || r.liked / r.decided >= usual ? towards : away, {
          kind,
          id: r.name,
          name: r.modelName,
          from,
        });
    }
  }
  return { towards: [...towards.values()], away: [...away.values()] };
}

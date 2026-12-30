import { describe, expect, it } from "vitest";

import type { TasteProfile } from "../../api/types.gen";
import { learntOf, themesNote } from "./leanings";

const profile = {
  asks: [
    { id: 1, kind: "want", phrase: "Lantern", count: 4 },
    { id: 2, kind: "avoid", phrase: "fog", count: 3 },
    { id: 3, kind: "avoid", phrase: "hats", count: 3, suggested: true },
  ],
  learnt: {
    liked: [{ kind: "words", name: "lantern", score: 1 }],
    disliked: [{ kind: "tags", name: "neon", score: 1 }],
  },
} as unknown as TasteProfile;

describe("learntOf", () => {
  it("lists each thing once with every way it was learnt, and leaves out what only waits as a suggestion", () => {
    const { towards, away } = learntOf(profile);
    expect(towards).toEqual([
      {
        kind: "words",
        id: "Lantern",
        ask: 1,
        from: ["Asked 4 Times", "Ratings & Creations"],
      },
    ]);
    expect(away.map((e) => e.id)).toEqual(["fog", "neon"]);
  });
  it("keeps a theme apart from a word asked for in the same terms", () => {
    const { towards } = learntOf({
      ...profile,
      learnt: { ...profile.learnt, liked: [{ kind: "themes", name: "Lantern", score: 2 }] },
    });
    expect(towards.map((e) => e.kind)).toEqual(["words", "themes"]);
  });
  it("sorts Dream's verdicts by its kind's usual rate, without those too few to tell", () => {
    const { towards, away } = learntOf(profile, {
      alike: { likes: [], results: [] },
      learnt: {},
      loras: [],
      profiles: [
        { name: "a", liked: 12, decided: 20 },
        { name: "b", liked: 2, decided: 20 },
        { name: "c", liked: 1, decided: 2 },
      ],
      tags: [],
    });
    expect(towards.at(-1)).toMatchObject({
      id: "a",
      from: ["Liked 12 of 20 in Dream"],
    });
    expect(away.at(-1)).toMatchObject({ id: "b" });
  });
});

it("says what of the themes fell back only once there are some", () => {
  const lost = "These themes may be out of date.";
  const learnt = { ...profile.learnt, lost };
  expect(themesNote({ ...profile, learnt })).toBeUndefined();
  for (const side of ["liked", "disliked"] as const) {
    const themes = [{ kind: "themes", name: "Harbours", score: 2 }];
    expect(themesNote({ ...profile, learnt: { ...learnt, [side]: themes } })).toBe(lost);
  }
});

import assert from "node:assert/strict";
import test from "node:test";

import { characterMentions } from "../../shared/characters.ts";
import { temporaryFolder } from "../fixtures/temporary.ts";

process.env.STUDIO_DATA_DIR = temporaryFolder("studio-cards-");
const { withPeople } = await import("./cards.ts");

const stack = (count: number) => ({
  kind: "image",
  editReferences: true,
  mediaInputs: Array.from({ length: count }, (_, index) => ({
    id: index ? `reference-${index + 1}` : "reference",
    role: "reference",
    ...(index ? { follows: index > 1 ? `reference-${index}` : "reference" } : {}),
  })),
});
type Character = NonNullable<Parameters<typeof withPeople>[0]["characters"]>[number];
const sora = {
  id: "chr-s",
  name: "Sora",
  description: "black bob",
  referenceIds: ["s1", "s2"],
} as Character;
const momo = {
  id: "chr-m",
  name: "Momo",
  description: "red curls.",
  referenceIds: ["m1", "m2"],
} as Character;
const lead = "with the same face, hair and build.";

test("mentions name saved people in any case, the longest name first, in the order first named", () => {
  const ann = { name: "Ann" };
  const anna = { name: "Anna Lee" };
  assert.deepEqual(
    characterMentions("@anna lee and @Ann, then @ANN again; @Annie and mail@x", [ann, anna]).map(
      ({ character, mentions }) => [character.name, mentions.map(({ at }) => at)],
    ),
    [
      ["Anna Lee", [0]],
      ["Ann", [14, 25]],
    ],
  );
});

test("a lone person's images fill the free reference slots and the mention becomes them", () => {
  const run = withPeople({
    prompt: "@Sora reading on a rainy tram",
    references: [],
    characters: [sora, momo],
    profile: stack(4),
  });
  assert.deepEqual(run.references, [
    { assetId: "s1", slot: "reference" },
    { assetId: "s2", slot: "reference-2" },
  ]);
  assert.equal(
    run.prompt,
    `The person from the reference images, black bob, ${lead} The person from the reference images reading on a rainy tram`,
  );
  // A rerun of the typed prompt with the run's references comes out the same.
  assert.deepEqual(
    withPeople({
      ...run,
      prompt: "@Sora reading on a rainy tram",
      characters: [sora],
      profile: stack(4),
    }),
    run,
  );
});

test("two people each send their primary image, numbered in the profile's slot order", () => {
  const placed = [{ assetId: "dress", slot: "reference" }];
  const run = withPeople({
    prompt: "A café. @Momo laughs with @sora",
    references: placed,
    characters: [sora, momo],
    profile: stack(3),
  });
  assert.deepEqual(run.references, [
    ...placed,
    { assetId: "m1", slot: "reference-2" },
    { assetId: "s1", slot: "reference-3" },
  ]);
  assert.equal(
    run.prompt,
    `The person from reference image 2, red curls, ${lead} The person from reference image 3, black bob, ${lead} A café. The person from reference image 2 laughs with the person from reference image 3`,
  );
  assert.throws(
    () =>
      withPeople({
        prompt: "@Momo and @Sora",
        references: placed,
        characters: [sora, momo],
        profile: stack(2),
      }),
    /no reference slot left for Sora/,
  );
});

test("a model that can't keep faces gets each person's name and looks in words", () => {
  for (const profile of [{ mediaInputs: [] }, { family: "sdxl", mediaInputs: [{ id: "start" }] }])
    assert.deepEqual(
      withPeople({ prompt: "@Sora at dawn, @nobody", references: [], characters: [sora], profile }),
      { prompt: "Sora, black bob at dawn, @nobody", references: [] },
    );
});

import assert from "node:assert/strict";
import test from "node:test";

import { characterLead } from "../shared/characters.ts";
import { temporaryFolder } from "./fixtures/temporary.js";

process.env.STUDIO_DATA_DIR = temporaryFolder("studio-cards-");
const { characterPrompt, characterReferences } = await import("./cards.js");

const stack = (count) => ({
  kind: "image",
  editReferences: true,
  mediaInputs: Array.from({ length: count }, (_, index) => ({
    id: index ? `reference-${index + 1}` : "reference",
    role: "reference",
    ...(index ? { follows: index > 1 ? `reference-${index}` : "reference" } : {}),
  })),
});

test("a character's other images follow its first in its reference stack's free places", () => {
  const character = { id: "chr-1", referenceIds: ["own", "two", "three", "four"] };
  const run = (references, profile) =>
    characterReferences({ references, characters: [character], profile }).map(
      ({ assetId, slot }) => `${assetId}@${slot}`,
    );
  const own = [{ assetId: "own", slot: "reference" }];
  assert.deepEqual(run(own, stack(10)), [
    "own@reference",
    "two@reference-2",
    "three@reference-3",
    "four@reference-4",
  ]);
  // Up to the stack's capacity, after a named reference.
  assert.deepEqual(
    run(
      [
        { assetId: "dress", slot: "reference" },
        { ...own[0], slot: "reference-2" },
      ],
      stack(3),
    ),
    ["dress@reference", "own@reference-2", "two@reference-3"],
  );
  // A slot taking several counts each place.
  assert.deepEqual(run(own, { editReferences: true, mediaInputs: [{ id: "reference", max: 3 }] }), [
    "own@reference",
    "two@reference",
    "three@reference",
  ]);
  // An img2img profile keeps its start image alone.
  assert.deepEqual(
    run(own, {
      family: "sdxl",
      mediaInputs: [{ id: "reference" }, { id: "reference-2", follows: "reference" }],
    }),
    ["own@reference"],
  );
});

test("two characters each keep one image and their leads name it by number", () => {
  const characters = [
    { id: "chr-a", referenceIds: ["ana", "ana-2"], description: "red hair" },
    { id: "chr-b", referenceIds: ["ben", "ben-2"], description: "grey beard" },
  ];
  const profile = stack(3);
  const prompt = `${characterLead("red hair")} ${characterLead("grey beard")} A close-up at the bar.`;
  // Drafted out of slot order: numbering follows the profile's slots.
  const drafted = [
    { assetId: "ben", slot: "reference-2" },
    { assetId: "ana", slot: "reference" },
  ];
  const references = characterReferences({ references: drafted, characters, profile });
  assert.deepEqual(references, drafted);
  assert.equal(
    characterPrompt({ prompt, references, characters, profile }),
    "The person from reference image 1, red hair, with the same face, hair and build. The person from reference image 2, grey beard, with the same face, hair and build. A close-up at the bar.",
  );
});

test("a character's lead names its reference images in the plural when the run sends several", () => {
  const character = { referenceIds: ["own", "two"], description: "red hair" };
  const prompt = `${characterLead(character.description)} At a café table.`;
  const run = (references) => characterPrompt({ prompt, references, characters: [character] });
  assert.equal(run([{ assetId: "own", slot: "reference" }]), prompt);
  assert.equal(
    run([
      { assetId: "own", slot: "reference" },
      { assetId: "two", slot: "reference-2" },
    ]),
    "The person from the reference images, red hair, with the same face, hair and build. At a café table.",
  );
});

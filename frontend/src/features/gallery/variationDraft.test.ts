import assert from "node:assert/strict";
import test from "node:test";

import { characterLead } from "../../../../shared/characters.ts";
import { variationDirections } from "../../../../shared/suggestions.ts";
import type { GenerationInput, Profile } from "../../types";
import { variationVariants } from "./variationDraft.ts";

const asset = (id: string, slot: string) => ({
  id,
  slot,
  name: id,
  thumbnailUrl: "",
  width: 100,
  height: 100,
});
const draftInput = (prompt: string, references: ReturnType<typeof asset>[]): GenerationInput => ({
  kind: "image",
  profileId: "custom:references",
  prompt,
  negative: "",
  width: 1024,
  height: 768,
  steps: 20,
  cfg: 5,
  seed: "",
  count: 1,
  fps: 24,
  frames: 1,
  loras: [],
  referenceAssets: references.map(({ id, slot }) => ({ assetId: id, slot })),
});
const rae = (reference: ReturnType<typeof asset>) => ({
  id: "rae",
  name: "Rae",
  description: "Rae with short black hair and brown eyes",
  referenceIds: [reference.id],
  references: [reference],
  createdAt: "",
  updatedAt: "",
  missing: 0,
});

test("keeps a character's lead, images and the seed while freeing a Style reference", () => {
  const references = [asset("rae-asset", "image"), asset("style-asset", "look")];
  const lead = characterLead("Rae with short black hair and brown eyes");
  const input = draftInput(`${lead} Waiting at a harbour.`, references);
  const profile = {
    defaults: {},
    mediaInputs: [{ id: "image" }, { id: "look", role: "style" }],
  } as Profile;
  const variants = variationVariants(
    { input, references, sessionId: "source-session", operation: "image", parentItemId: "source" },
    profile,
    0,
    {},
    [rae(references[0])],
    variationDirections.map((request) => ({
      request,
      label: `New ${request}`,
      prompt: `A variation of the ${request}.`,
      action: "recreate",
    })),
  );
  assert.deepEqual(
    variants.map((variant) => variant.input.referenceAssets.map(({ assetId }) => assetId)),
    // Light, Outfit, Pose, Scene and Style.
    [
      ["rae-asset"],
      ["rae-asset"],
      ["rae-asset", "style-asset"],
      ["rae-asset", "style-asset"],
      ["rae-asset"],
    ],
  );
  for (const variant of variants) {
    assert.ok(variant.input.prompt.startsWith(lead));
    assert.equal(variant.input.seed, 0);
  }
});

test("a result's linked character keeps its reference in a variation", () => {
  const reference = asset("rae-asset", "look");
  const input = draftInput("Waiting at a harbour.", [reference]);
  const profile = { defaults: {}, mediaInputs: [{ id: "look", role: "style" }] } as Profile;
  const [variant] = variationVariants(
    { input, references: [reference], sessionId: "source-session", operation: "image" },
    profile,
    undefined,
    { resultSet: { id: "set", title: "Set", index: 0, character: { id: "rae", name: "Rae" } } },
    [{ ...rae(reference), description: "" }],
    [{ request: "style", label: "New Style", prompt: "A painted harbour.", action: "recreate" }],
  );
  assert.deepEqual(variant?.input.referenceAssets, input.referenceAssets);
});

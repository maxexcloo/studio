import assert from "node:assert/strict";
import test from "node:test";

import {
  characterLead,
  characterProfiles,
  startImageSlot,
  withCharacter,
} from "../shared/characters.ts";

test("a character's lead starts a prompt once", () => {
  const description = "red-haired woman in her thirties, freckles";
  const lead = characterLead(description);
  assert.equal(
    lead,
    "The person from the reference image, red-haired woman in her thirties, freckles, with the same face, hair and build.",
  );
  for (const [prompt, led] of [
    ["", lead],
    ["In a green cloak on a misty forest path", `${lead} In a green cloak on a misty forest path`],
  ]) {
    assert.equal(withCharacter(prompt, description), led);
    assert.equal(withCharacter(led, description), led);
  }
  assert.equal(
    characterLead(""),
    "The person from the reference image with the same face, hair and build.",
  );
});

test("characters go to a family that keeps them, then to other editing models, never img2img", () => {
  const slot = [{ id: "reference" }];
  const profiles = [
    { id: "kromafine", family: "krea2", mediaInputs: slot },
    { id: "klein", family: "flux2_klein_9b", editReferences: true, mediaInputs: slot },
    {
      id: "qwen",
      family: "qwen_image_21",
      editReferences: true,
      keepsCharacters: true,
      mediaInputs: slot,
    },
  ];
  assert.deepEqual(
    characterProfiles(profiles).map((profile) => profile.id),
    ["qwen", "klein"],
  );
  assert.deepEqual(
    characterProfiles(profiles.slice(0, 2), ["kromafine", "klein"]).map((profile) => profile.id),
    ["klein"],
  );
});

test("a reference is the img2img start image only where the profile neither edits with it nor guides by it", () => {
  const slots = [{ id: "image" }, { id: "style", role: "style" }];
  assert.equal(startImageSlot({ mediaInputs: slots }), "image");
  assert.equal(
    startImageSlot({ mediaInputs: [{ id: "first" }, { id: "go", role: "start" }] }),
    "go",
  );
  assert.equal(startImageSlot({ editReferences: true, mediaInputs: slots }), undefined);
  assert.equal(startImageSlot({ mediaInputs: [{ id: "style", role: "style" }] }), undefined);
  assert.equal(startImageSlot({ mediaInputs: [] }), undefined);
});

import assert from "node:assert/strict";
import test from "node:test";

import {
  cardImageNote,
  cardImageSlots,
  characterLead,
  characterProfiles,
  composePrompt,
  identitySlot,
  outfitPart,
  scenePart,
  sceneShot,
  startImageSlot,
  withCharacter,
  withPart,
  withoutPart,
} from "../shared/characters.ts";

test("a character's lead starts a prompt once, and removing it restores the prompt", () => {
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
    assert.equal(withoutPart(led, characterLead(description)), prompt);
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
  // An Identity slot (such as PuLID's) keeps the face too, so it joins the families that keep characters.
  const pulid = {
    id: "pulid",
    family: "sdxl",
    mediaInputs: [{ id: "start" }, { id: "face", role: "identity" }],
  };
  assert.deepEqual(
    characterProfiles([...profiles, pulid], ["pulid"]).map((profile) => profile.id),
    ["pulid", "qwen", "klein"],
  );
  assert.equal(identitySlot(pulid), "face");
});

test("a shot composes character, outfit, scene, action and camera in the wording proven on live", () => {
  const looks = "woman in her forties, short dark curly hair";
  const parts = {
    outfit: "a yellow raincoat and black rubber boots.",
    scene: "a rainy city street at night",
    action: "walking towards the camera",
    camera: "full-length shot",
  };
  assert.equal(
    composePrompt({ character: looks, ...parts }),
    `${characterLead(looks)} The person wears a yellow raincoat and black rubber boots. A rainy city street at night, in place of the reference image's background. Walking towards the camera. Full-length shot.`,
  );
  // Without the image the description leads alone and the scene has no reference background to replace.
  assert.equal(
    composePrompt({ character: looks, ...parts, fromImage: false }),
    `${looks}. The person wears a yellow raincoat and black rubber boots. A rainy city street at night. Walking towards the camera. Full-length shot.`,
  );
  assert.equal(composePrompt({ scene: "a café", action: "reading" }), "A café. Reading.");
});

test("a scene's approved angle lends its camera and image, and a new viewpoint keeps only the layout", () => {
  const card = {
    description: "a small café",
    layout: "the counter along the back wall, arched windows on the left",
    angles: [
      { name: "Doorway", camera: "Wide shot from the doorway", referenceId: "door" },
      { name: "Counter", camera: "From behind the counter, looking out" },
    ],
    referenceIds: ["door", "other"],
  };
  const shot = (camera) => sceneShot(card, camera);
  assert.deepEqual(shot("doorway"), {
    scene: card.description,
    layout: card.layout,
    camera: "Wide shot from the doorway",
    image: "door",
  });
  assert.equal(shot("Counter").image, undefined);
  assert.deepEqual(
    [shot("Reverse angle from the windows").camera, shot("Reverse angle from the windows").image],
    ["Reverse angle from the windows", undefined],
  );
  assert.equal(shot("").image, "door");
  assert.equal(sceneShot({ ...card, angles: undefined }, "Low angle").image, "door");
  assert.equal(
    composePrompt({ scene: card.description, layout: card.layout, camera: "From the windows" }),
    "A small café. The counter along the back wall, arched windows on the left. From the windows.",
  );
});

test("an outfit and a scene go in after the character's lead in that order, and come out again", () => {
  const lead = characterLead("red-haired ranger");
  const outfit = outfitPart("a green cloak and leather boots");
  const scene = scenePart("a misty forest at dawn", true);
  // Picked in either order, the prompt reads lead, outfit, scene, then the person's own words.
  const sceneFirst = withPart(`${lead} Walking slowly.`, scene, [lead]);
  assert.equal(withPart(sceneFirst, outfit, [lead]), `${lead} ${outfit} ${scene} Walking slowly.`);
  assert.equal(
    withoutPart(withPart(`${lead} Walking slowly.`, outfit, [lead]), outfit),
    `${lead} Walking slowly.`,
  );
  assert.equal(withPart("Walking slowly.", outfit), `${outfit} Walking slowly.`);
});

test("an outfit written as its own sentence reads on in the outfit's sentence, names kept", () => {
  assert.equal(outfitPart("A plain grey hoodie."), "The person wears a plain grey hoodie.");
  assert.equal(outfitPart("Levi's jeans"), "The person wears Levi's jeans.");
});

test("a reference is the img2img start image only where the profile neither edits with it nor guides by it", () => {
  const slots = [{ id: "image" }, { id: "face", role: "identity" }];
  assert.equal(startImageSlot({ mediaInputs: slots }), "image");
  assert.equal(
    startImageSlot({ mediaInputs: [{ id: "first" }, { id: "go", role: "start" }] }),
    "go",
  );
  assert.equal(startImageSlot({ editReferences: true, mediaInputs: slots }), undefined);
  assert.equal(startImageSlot({ mediaInputs: [{ id: "style", role: "style" }] }), undefined);
  assert.equal(startImageSlot({ mediaInputs: [] }), undefined);
});

test("outfit and scene images take a Style and a Pose/Layout slot, or spare plain slots on an editing model, else stay words", () => {
  const both = { outfit: true, scene: true };
  const plain = (count) =>
    Array.from({ length: count }, (_, index) => ({ id: `image${index + 1}` }));
  // An editing model: the character's image first, then the outfit's, then the scene's.
  assert.deepEqual(
    cardImageSlots({ editReferences: true, mediaInputs: plain(3) }, ["image1"], both),
    {
      outfit: "image2",
      scene: "image3",
    },
  );
  // One spare slot: the outfit's image goes in, the scene stays words.
  assert.deepEqual(
    cardImageSlots({ editReferences: true, mediaInputs: plain(2) }, ["image1"], both),
    {
      outfit: "image2",
    },
  );
  assert.deepEqual(
    cardImageSlots({ editReferences: true, mediaInputs: plain(2) }, ["image1"], { scene: true }),
    {
      scene: "image2",
    },
  );
  // Guiding roles (#474): Style takes the outfit, Pose/Layout the scene, never the start or Identity.
  const roles = [
    { id: "start", role: "start" },
    { id: "face", role: "identity" },
    { id: "look", role: "style" },
    { id: "pose", role: "layout" },
  ];
  assert.deepEqual(cardImageSlots({ mediaInputs: roles }, ["face"], both), {
    outfit: "look",
    scene: "pose",
  });
  const explicit = [...roles, { id: "clothes", role: "outfit" }, { id: "stance", role: "pose" }];
  assert.deepEqual(cardImageSlots({ mediaInputs: explicit }, ["face"], both), {
    outfit: "clothes",
    scene: "pose",
  });
  assert.deepEqual(cardImageSlots({ mediaInputs: explicit }, ["face", "pose"], both), {
    outfit: "clothes",
  });
  assert.deepEqual(cardImageSlots({ mediaInputs: roles.slice(0, 2) }, ["face"], both), {});
  // An img2img model's plain slot is what the result is drawn from: no card image goes there.
  assert.deepEqual(cardImageSlots({ mediaInputs: plain(3) }, ["image1"], both), {});
  assert.deepEqual(
    cardImageSlots({ editReferences: true, mediaInputs: plain(3) }, ["image1"], {}),
    {},
  );
  assert.equal(
    cardImageNote("Outfit", 1),
    "Outfit described in words; this model takes 1 reference.",
  );
  assert.equal(
    cardImageNote("Scene", 2),
    "Scene described in words; this model takes 2 references.",
  );
});

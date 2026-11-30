import assert from "node:assert/strict";
import test from "node:test";

import { referenceCandidates, referencePrompt } from "../shared/characters.ts";
import { findDirectRoute } from "./domain/direct-route.ts";
import { temporaryFolder } from "./fixtures/temporary.js";

process.env.STUDIO_DATA_DIR = temporaryFolder("studio-card-references-");
const { registerCardReferenceRoutes } = await import("./card-references.js");
const { addPickedReference, cardOf, listCards, registerCardRoutes } = await import("./cards.js");
const { addGalleryItems } = await import("./gallery/store.js");

test("each card kind draws its references plainly from its description", () => {
  assert.match(
    referencePrompt("characters", "red-haired woman in her thirties, freckles."),
    /^Full-body reference photo of red-haired woman in her thirties, freckles, .*plain light gray studio background/,
  );
  // An outfit comes without a face, and a scene without people.
  assert.match(
    referencePrompt("outfits", "yellow raincoat, black rubber boots"),
    /on a mannequin: yellow raincoat, black rubber boots\. The whole outfit in view, footwear included/,
  );
  assert.equal(
    referencePrompt("scenes", " rainy city street at night "),
    "Wide establishing shot of rainy city street at night, empty of people, natural light, sharp focus.",
  );
});

test("Generate References saves a new character waiting on its candidates, whose pick becomes its image", async () => {
  const app = {};
  const queued = [];
  registerCardReferenceRoutes(app, {
    profiles: async () => [
      { id: "radiance", kind: "image", model: "m", workflow: "w", defaults: { steps: 8 } },
      { id: "stopped", kind: "image", ready: false },
    ],
    queue: async (_account, body) => {
      queued.push(body);
      return {
        status: 201,
        payload: {
          id: "compare-1",
          variants: body.variants.map((variant, index) => ({ jobId: `job-${index}` })),
        },
      };
    },
  });
  const run = (body) =>
    findDirectRoute(app, "POST", "/api/characters/references").run(
      { userId: "artist", authenticated: true, features: { characters: true } },
      { params: {}, query: {}, body },
    );
  const mara = { name: "Mara", description: "red-haired ranger", referenceIds: [] };
  // Only a ready image model the account may use draws them, and nothing is saved or queued else.
  assert.equal((await run({ ...mara, profileId: "stopped" })).status, 400);
  assert.equal((await run({ ...mara, description: "", profileId: "radiance" })).status, 400);
  assert.equal(queued.length + listCards("characters", "artist").length, 0);
  const made = await run({ ...mara, profileId: "radiance" });
  assert.equal(made.status, 201, JSON.stringify(made.payload));
  const [{ variants }] = queued;
  assert.equal(variants.length, referenceCandidates);
  assert.equal(new Set(variants.map(({ input }) => input.seed)).size, referenceCandidates);
  assert.deepEqual(
    [variants[0].input.profileId, variants[0].input.steps, variants[0].input.prompt],
    ["radiance", 8, referencePrompt("characters", "red-haired ranger")],
  );
  assert.equal(made.payload.character.candidates, "compare-1");
  assert.deepEqual(made.payload.character.references, []);
  // The pick joins its images, once; another account's pick of the same id changes nothing.
  addPickedReference("other", "compare-1", "theirs");
  addPickedReference("artist", "compare-1", "pick-1");
  addPickedReference("artist", "compare-1", "pick-1");
  assert.deepEqual(cardOf("artist", "compare-1").card.referenceIds, ["pick-1"]);
  assert.equal(cardOf("other", "compare-1"), undefined);
});

test("a legacy character can approve and replace individual views using only its owner's images", async () => {
  const app = {};
  const queued = [];
  registerCardRoutes(app);
  registerCardReferenceRoutes(app, {
    profiles: async () => [
      { id: "image", kind: "image", editReferences: true, mediaInputs: [{ id: "reference" }] },
    ],
    queue: async (_account, body) => {
      queued.push(body);
      return { status: 201, payload: { id: `views-${queued.length}` } };
    },
  });
  const run = (method, path, body, params = {}, userId = "view-artist") =>
    findDirectRoute(app, method, path).run(
      { userId, authenticated: true, features: { characters: true } },
      { params, query: {}, body },
    );
  const assets = ["original", "angle", "body", "spare", "new-portrait", "new-body", "foreign"];
  addGalleryItems(
    assets.map((id) => ({
      id,
      ownerId: id === "foreign" ? "other-artist" : "view-artist",
      url: `/view?filename=${id}.png&type=output`,
      type: "image",
      status: "done",
      createdAt: new Date().toISOString(),
    })),
  );
  const legacy = {
    name: "Mara",
    description: "red-haired ranger",
    referenceIds: assets.slice(0, 4),
  };
  const made = await run("POST", "/api/characters", legacy);
  assert.equal(made.status, 201, JSON.stringify(made.payload));
  const { id } = made.payload.character;
  assert.equal(made.payload.character.views, undefined);
  assert.deepEqual(made.payload.character.referenceIds, legacy.referenceIds);

  const edit = (fields, owner) => run("PUT", "/api/characters/:id", fields, { id }, owner);
  const draw = (fields, view, owner) =>
    run(
      "POST",
      "/api/characters/references",
      { ...fields, view, id, profileId: "image" },
      {},
      owner,
    );
  const read = () => listCards("characters", "view-artist")[0];
  const labeled = {
    ...legacy,
    views: { portrait: "original", threeQuarter: "angle", fullBody: "body" },
  };
  assert.equal((await edit({ ...legacy, views: { portrait: "foreign" } })).status, 400);
  assert.equal(
    (await edit({ ...legacy, referenceIds: ["foreign"], views: { portrait: "foreign" } })).status,
    400,
  );
  assert.equal(
    (await edit({ ...legacy, views: { portrait: "original", threeQuarter: "original" } })).status,
    400,
  );
  assert.equal((await edit(labeled, "other-artist")).status, 404);
  assert.equal((await edit(labeled)).status, 200);
  assert.equal((await edit(legacy)).status, 200);
  assert.deepEqual(read().views, labeled.views);
  assert.deepEqual(read().referenceIds, legacy.referenceIds);
  assert.equal((await draw(labeled, "side")).status, 400);
  assert.equal((await draw(labeled, "portrait", "other-artist")).status, 404);
  assert.equal((await draw(legacy, "portrait")).status, 201);
  assert.equal((await draw(labeled, "fullBody")).status, 201);
  assert.match(queued[0].variants[0].input.prompt, /^Head-and-shoulders /);
  assert.match(queued[1].variants[0].input.prompt, /^Full-body /);
  assert.match(referencePrompt("characters", legacy.description, "threeQuarter"), /45 degrees/);
  assert.equal(cardOf("view-artist", "views-1").view, "portrait");
  assert.deepEqual(read().views, labeled.views);

  addPickedReference("other-artist", "views-1", "foreign");
  addPickedReference("view-artist", "views-1", "foreign");
  assert.deepEqual(read().views, labeled.views);
  addPickedReference("view-artist", "views-1", "new-portrait");
  addPickedReference("view-artist", "views-1", "new-portrait");
  addPickedReference("view-artist", "views-2", "new-body");
  const approved = {
    ...legacy,
    referenceIds: ["new-portrait", "angle", "new-body", "spare"],
    views: { portrait: "new-portrait", threeQuarter: "angle", fullBody: "new-body" },
  };
  assert.deepEqual(read().referenceIds, approved.referenceIds);
  assert.deepEqual(read().views, approved.views);

  assert.equal((await draw(approved, "portrait")).status, 201);
  assert.equal(cardOf("view-artist", "views-1"), undefined);
  const manual = { ...approved, views: { ...approved.views, portrait: "spare" } };
  assert.equal((await edit(manual)).status, 200);
  assert.equal(cardOf("view-artist", "views-3"), undefined);
  addPickedReference("view-artist", "views-3", "original");
  assert.deepEqual(read().views, manual.views);
  assert.deepEqual(read().referenceIds, manual.referenceIds);
});

test("individual views use the approved portrait in a compatible authorised model's exact slot", async () => {
  const app = {};
  const queued = [];
  const text = { id: "text", kind: "image" };
  const incompatible = {
    id: "two-images",
    kind: "image",
    editReferences: true,
    mediaInputs: [{ id: "pair", min: 2 }],
  };
  const edit = {
    id: "edit",
    kind: "image",
    ready: true,
    mediaInputs: [
      { id: "style", role: "style" },
      { id: "face", role: "identity", required: true },
    ],
  };
  registerCardRoutes(app);
  registerCardReferenceRoutes(app, {
    profiles: async ({ userId }) =>
      userId === "anchor-artist" ? [text, incompatible, edit] : [text, incompatible],
    queue: async (_account, body, exactReferences) => {
      queued.push({ ...body, exactReferences });
      return { status: 201, payload: { id: `anchor-${queued.length}` } };
    },
  });
  const run = (method, path, body, params = {}, userId = "anchor-artist") =>
    findDirectRoute(app, method, path).run(
      { userId, authenticated: true, features: { characters: true } },
      { params, query: {}, body },
    );
  for (const [id, ownerId] of [
    ["approved-face", "anchor-artist"],
    ["foreign-face", "other-artist"],
  ]) {
    addGalleryItems([
      {
        id,
        ownerId,
        url: `/view?filename=${id}.png&type=output`,
        type: "image",
        status: "done",
        createdAt: new Date().toISOString(),
      },
    ]);
  }
  const fields = { name: "Ivo", description: "a tall smith", referenceIds: ["approved-face"] };
  const legacy = (await run("POST", "/api/characters", fields)).payload.character;
  const draw = (body, userId) =>
    run(
      "POST",
      "/api/characters/references",
      {
        ...fields,
        id: legacy.id,
        view: "threeQuarter",
        profileId: "edit",
        ...body,
      },
      {},
      userId,
    );
  assert.equal((await draw({})).status, 201);
  assert.equal(queued[0].variants[0].input.profileId, "text");
  assert.deepEqual(queued[0].variants[0].input.referenceAssets, []);
  assert.equal(queued[0].exactReferences, false);
  const views = { portrait: "approved-face" };
  assert.equal(
    (await run("PUT", "/api/characters/:id", { ...fields, views }, { id: legacy.id })).status,
    200,
  );
  const switched = await draw({ profileId: "two-images" });
  assert.equal(switched.status, 201);
  assert.equal(switched.payload.profile.id, "edit");
  assert.equal(queued[1].exactReferences, true);
  for (const { input } of queued[1].variants) {
    assert.equal(input.profileId, "edit");
    assert.deepEqual(input.referenceAssets, [{ assetId: "approved-face", slot: "face" }]);
    assert.match(input.prompt, /same person shown in the reference image.*45 degrees.*Preserve/s);
  }
  assert.equal((await draw({ profileId: "text" }, "other-artist")).status, 404);
  assert.equal((await draw({ profileId: "no-grant" })).status, 400);
  assert.equal(
    (await draw({ referenceIds: ["foreign-face"], views: { portrait: "foreign-face" } })).status,
    400,
  );
  edit.ready = false;
  assert.deepEqual(await draw({ profileId: "text" }), {
    status: 400,
    payload: {
      ok: false,
      error: "No ready image model accepts this character reference on its own.",
    },
  });
  assert.equal(queued.length, 2);
  edit.ready = true;
  assert.equal((await draw({ id: undefined, referenceIds: [] })).status, 201);
  assert.equal(queued[2].variants[0].input.profileId, "text");
  assert.deepEqual(queued[2].variants[0].input.referenceAssets, []);
});
